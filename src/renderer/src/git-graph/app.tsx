import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { GRAPH_PAGE, MAX_GRAPH_COMMITS } from '../../../shared/bounded'
import {
  type GraphCommit,
  type GraphLog,
  type GraphMenuTarget,
  type GraphPrompt,
  type GraphQuery,
  type GraphRef,
  type GraphWindowState,
  layoutGraph,
  matchesFind,
  WORKTREE,
} from '../../../shared/git-graph'
import { TOOLBAR_HEIGHT, TRAFFIC_LIGHTS_INSET } from '../../../shared/layout'
import { IS_MAC } from '../../../shared/platform'
import type { ScmState } from '../../../shared/source-control'
import { gui } from '../lib/api'
import { cn } from '../lib/cn'
import { Input } from '../lib/field'
import { ChevronDown, ChevronUp, CloudDownload, RefreshCw, Search, X } from '../lib/icons'
import { Banner } from '../lib/surface'
import { useWindowTooltips } from '../lib/tooltips'
import { Button, IconButton, Spinner, Switch } from '../lib/ui'
import { IconThemeContext } from '../source-control/file-icon'
import { BranchFilter } from './branch-filter'
import { CommitCard, type DotHover } from './commit-card'
import { Details, type FilesView } from './details'
import { formatDate } from './format'
import { GraphCell, graphWidth, ROW_HEIGHT } from './graph-cell'
import { PromptDialog } from './prompt'
import { RefLabel } from './ref-label'
import { type Gap, rowAt, rowTop, tableHeight } from './rows'

type Repo = Extract<ScmState, { kind: 'repo' }>

/** Opens main's menu for a commit or a branch or tag, where the pointer is. */
export type OpenMenu = (target: GraphMenuTarget, event: React.MouseEvent<HTMLElement>) => void

/** The graph column never takes more than this; past it the lanes are cut off */
const MAX_GRAPH_WIDTH = 360
/** Rows drawn past the edges of what's in sight, so a quick scroll shows no gap */
const OVERSCAN = 12
/** The details pane's height, at first and at its smallest */
const DETAILS_HEIGHT = 340
const DETAILS_MIN = 160
/** Tree or list, as last chosen in this window */
const VIEW_KEY = 'gui:git-graph-files-view'

function savedView(): FilesView {
  try {
    return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'tree'
  } catch {
    return 'tree'
  }
}

/** A row of the table: a commit, or the Uncommitted Changes above HEAD. */
type Row = GraphCommit

const uncommittedCount = (repo: Repo) =>
  repo.staged.files.length +
  repo.staged.more +
  repo.changes.files.length +
  repo.changes.more +
  repo.conflicts.files.length +
  repo.conflicts.more

/**
 * The Git Graph window: the project's history as a graph, newest first, with its branches and
 * tags, as VS Code's Git Graph shows it. Main reads git (main/git-graph-window.ts); this page
 * only asks and draws. Choosing a commit shows what it changed below.
 */
export function GitGraph() {
  useWindowTooltips()
  const [win, setWin] = useState<GraphWindowState | null>(null)
  const [query, setQuery] = useState<GraphQuery>({ refs: null, remotes: true, limit: GRAPH_PAGE })
  const [log, setLog] = useState<GraphLog | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    const off = gui.onGraphWindow((next) => setWin(next))
    void gui.getGraph().then((first) => {
      if (live && first) setWin((had) => had ?? first)
    })
    return () => {
      live = false
      off()
    }
  }, [])

  useEffect(() => {
    document.title = win ? `Git Graph — ${win.project}` : 'Git Graph'
  }, [win?.project, win])

  const version = win?.version ?? -1
  const isRepo = win?.scm.kind === 'repo'
  useEffect(() => {
    if (!isRepo || version < 0) return
    let live = true
    setLoading(true)
    gui
      .graphLog(query)
      .then((next) => {
        if (!live) return
        setLog(next)
        setFailed(null)
      })
      .catch((error: unknown) => {
        if (live) setFailed(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [query, version, isRepo])

  const repo = win?.scm.kind === 'repo' ? win.scm : null
  const dirty = repo ? uncommittedCount(repo) : 0
  const rows = useMemo<Row[]>(() => {
    if (!log) return []
    const showWorktree =
      dirty > 0 && log.head !== null && log.commits.some((commit) => commit.hash === log.head)
    if (!showWorktree || !log.head) return log.commits
    const worktree: Row = {
      hash: WORKTREE,
      parents: [log.head],
      author: '',
      email: '',
      date: 0,
      subject: `Uncommitted Changes (${dirty.toLocaleString()})`,
    }
    return [worktree, ...log.commits]
  }, [log, dirty])
  const layout = useMemo(() => layoutGraph(rows), [rows])
  const refsAt = useMemo(() => {
    const at = new Map<string, GraphRef[]>()
    for (const ref of log?.refs ?? []) at.set(ref.hash, [...(at.get(ref.hash) ?? []), ref])
    return at
  }, [log])

  // The chosen commit goes once it isn't listed (a branch filter, a reset elsewhere).
  useEffect(() => {
    if (selected && log && !rows.some((row) => row.hash === selected)) setSelected(null)
  }, [rows, log, selected])

  const [find, setFind] = useState('')
  const [found, setFound] = useState(0)
  const matches = useMemo(
    () =>
      find.trim()
        ? rows.flatMap((row, index) =>
            row.hash !== WORKTREE && matchesFind(row, refsAt.get(row.hash) ?? [], find)
              ? [index]
              : [],
          )
        : [],
    [rows, refsAt, find],
  )
  const matchSet = useMemo(() => new Set(matches), [matches])
  const current = matches.length ? matches[Math.min(found, matches.length - 1)] : undefined

  const [detailsHeight, setDetailsHeight] = useState(DETAILS_HEIGHT)
  const [filesView, setFilesView] = useState(savedView)
  const selectedIndex = selected ? rows.findIndex((row) => row.hash === selected) : -1
  const selectedRow = rows[selectedIndex]
  const gap: Gap | null = selectedRow ? { at: selectedIndex, height: detailsHeight } : null
  const gapNow = useRef(gap)
  gapNow.current = gap

  const table = useRef<HTMLDivElement>(null)
  /** Scrolls the least that brings `top` to `bottom` into sight, or else `top`. */
  const reveal = useCallback((top: number, bottom: number) => {
    const box = table.current
    if (!box) return
    if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight
    if (top < box.scrollTop) box.scrollTop = top
  }, [])
  useEffect(() => {
    if (current === undefined) return
    const top = rowTop(current, gapNow.current)
    reveal(top, top + ROW_HEIGHT)
  }, [current, reveal])
  const step = (by: number) => {
    if (!matches.length) return
    setFound((at) => (Math.min(at, matches.length - 1) + by + matches.length) % matches.length)
  }

  const [prompt, setPrompt] = useState<GraphPrompt | null>(null)
  /** Main's menu for what was right-clicked; a choice that needs a name comes back to ask. */
  const openMenu: OpenMenu = (target, event) => {
    event.preventDefault()
    event.stopPropagation()
    // From the keyboard (the menu key, ⇧F10) there's no pointer: under what has the focus.
    const box = event.currentTarget.getBoundingClientRect()
    const keyboard = event.clientX === 0 && event.clientY === 0
    const at = keyboard
      ? { x: Math.round(box.left + 8), y: Math.round(box.bottom) }
      : { x: event.clientX, y: event.clientY }
    void gui.graphMenu(target, at).then((next) => {
      if (next) setPrompt(next)
    })
  }

  const select = (hash: string | null) => {
    // Drawn at once, so the scroll below lands before the next frame: details that closed
    // above the view would otherwise pull the rows up for a frame.
    flushSync(() => setSelected(hash))
    const index = hash ? rows.findIndex((row) => row.hash === hash) : -1
    if (index < 0) return
    // Its row and the details under it in sight, the row first. Its details don't move it.
    const top = rowTop(index, null)
    reveal(top, top + ROW_HEIGHT + detailsHeight)
    // Drawn once it's in sight: the keyboard follows it, so the arrows go on from there.
    requestAnimationFrame(() =>
      table.current
        ?.querySelector<HTMLElement>(`[data-row="${hash}"]`)
        ?.focus({ preventScroll: true }),
    )
  }

  const onTableKey = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') return setSelected(null)
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const at = rows.findIndex((row) => row.hash === selected)
    const next = event.key === 'ArrowDown' ? at + 1 : at < 0 ? 0 : at - 1
    const row = rows[Math.max(0, Math.min(rows.length - 1, next))]
    if (row) select(row.hash)
  }

  const width = Math.min(MAX_GRAPH_WIDTH, graphWidth(layout.lanes))

  return (
    <IconThemeContext.Provider value={win?.icons ?? 'material'}>
      <div className="flex h-dvh flex-col bg-canvas text-body text-fg">
        <header
          className="drag flex shrink-0 items-center gap-2 border-b-hairline border-line bg-surface pr-3"
          style={{ height: TOOLBAR_HEIGHT, paddingLeft: IS_MAC ? TRAFFIC_LIGHTS_INSET : 12 }}
        >
          <h1 className="shrink-0 font-semibold">Git Graph</h1>
          {win && <span className="min-w-0 shrink truncate text-muted">{win.project}</span>}
          {log && (
            <div className="no-drag flex items-center gap-2 pl-2">
              <BranchFilter
                refs={log.refs}
                remotes={query.remotes}
                shown={query.refs}
                onChange={(refs) => setQuery((had) => ({ ...had, refs, limit: GRAPH_PAGE }))}
              />
              <label
                htmlFor="graph-remotes"
                className="flex items-center gap-1.5 text-small text-muted"
              >
                <Switch
                  id="graph-remotes"
                  checked={query.remotes}
                  label="Show remote branches"
                  disabled={query.refs !== null}
                  onCheckedChange={(remotes) => setQuery((had) => ({ ...had, remotes }))}
                />
                Remote branches
              </label>
            </div>
          )}
          <div className="flex-1" />
          {repo && (
            <div className="no-drag flex items-center gap-1">
              <Input
                aria-label="Find commits"
                placeholder="Find"
                value={find}
                className="w-56"
                leading={
                  <Search className="mr-1.5 ml-2 size-3.5 shrink-0 text-subtle" aria-hidden />
                }
                trailing={
                  find ? (
                    <span className="flex shrink-0 items-center gap-0.5 pr-1 text-caption text-muted tabular-nums">
                      {matches.length
                        ? `${Math.min(found, matches.length - 1) + 1} of ${matches.length}`
                        : 'None'}
                      <IconButton size="xs" label="Clear" icon={X} onClick={() => setFind('')} />
                    </span>
                  ) : undefined
                }
                onChange={(event) => {
                  setFind(event.target.value)
                  setFound(0)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') step(event.shiftKey ? -1 : 1)
                  else if (event.key === 'Escape') setFind('')
                }}
              />
              <IconButton
                size="sm"
                label="Previous match"
                icon={ChevronUp}
                disabled={!matches.length}
                onClick={() => step(-1)}
              />
              <IconButton
                size="sm"
                label="Next match"
                icon={ChevronDown}
                disabled={!matches.length}
                onClick={() => step(1)}
              />
              <IconButton
                size="sm"
                label="Fetch from remotes"
                icon={CloudDownload}
                loading={repo.busy === 'fetch'}
                disabled={!repo.hasRemote || (repo.busy !== null && repo.busy !== 'fetch')}
                onClick={() => gui.graphFetch()}
              />
              <IconButton
                size="sm"
                label="Refresh"
                icon={RefreshCw}
                loading={loading}
                onClick={() => gui.graphRefresh()}
              />
            </div>
          )}
        </header>
        {repo && <Banners repo={repo} />}
        {prompt && <PromptDialog prompt={prompt} onClose={() => setPrompt(null)} />}

        {!win || (isRepo && !log && !failed) ? (
          <Centered>
            <Spinner size="md" />
          </Centered>
        ) : !repo ? (
          <Centered>
            <p className="text-muted">{notRepo(win.scm)}</p>
          </Centered>
        ) : failed && !log ? (
          <Centered>
            <p className="max-w-md text-center text-muted">
              Git couldn’t read the history: {failed}
            </p>
          </Centered>
        ) : log && !rows.length ? (
          <Centered>
            <p className="text-muted">No commits yet.</p>
          </Centered>
        ) : (
          <>
            <div
              className="grid shrink-0 items-center border-b-hairline border-line bg-surface text-caption font-medium text-muted"
              style={{ gridTemplateColumns: columns(width), height: 24 }}
            >
              <span className="pl-2.5">Graph</span>
              <span className="pl-2">Description</span>
              <span className="pl-2">Date</span>
              <span className="pl-2">Author</span>
              <span className="pl-2">Commit</span>
            </div>
            <Table
              tableRef={table}
              rows={rows}
              layout={layout}
              width={width}
              head={log?.head ?? null}
              branch={log?.branch ?? null}
              refsAt={refsAt}
              allRefs={log?.refs ?? []}
              selected={selected}
              matches={matchSet}
              current={current}
              onSelect={(hash) => select(hash === selected ? null : hash)}
              onKeyDown={onTableKey}
              onMenu={openMenu}
              gap={gap}
              details={
                selectedRow &&
                gap && (
                  <Details
                    key={selectedRow.hash}
                    row={selectedRow}
                    color={layout.rows[selectedIndex]?.color ?? 0}
                    repo={repo}
                    refs={refsAt.get(selectedRow.hash) ?? []}
                    branch={log?.branch ?? null}
                    top={rowTop(gap.at, gap) + ROW_HEIGHT}
                    height={detailsHeight}
                    onResize={(height) =>
                      setDetailsHeight(
                        Math.max(
                          DETAILS_MIN,
                          Math.min(window.innerHeight - 160, Math.round(height)),
                        ),
                      )
                    }
                    view={filesView}
                    onView={(next) => {
                      setFilesView(next)
                      try {
                        localStorage.setItem(VIEW_KEY, next)
                      } catch {}
                    }}
                    onSelect={(hash) => select(hash)}
                    onMenu={openMenu}
                    listed={(hash) => rows.some((row) => row.hash === hash)}
                    onClose={() => setSelected(null)}
                  />
                )
              }
              footer={
                log?.more ? (
                  <div className="flex justify-center py-3">
                    <Button
                      size="sm"
                      loading={loading}
                      disabled={query.limit >= MAX_GRAPH_COMMITS}
                      onClick={() =>
                        setQuery((had) => ({
                          ...had,
                          limit: Math.min(MAX_GRAPH_COMMITS, had.limit + GRAPH_PAGE),
                        }))
                      }
                    >
                      {query.limit >= MAX_GRAPH_COMMITS
                        ? `Showing the newest ${MAX_GRAPH_COMMITS.toLocaleString()} commits`
                        : 'Load More Commits'}
                    </Button>
                  </div>
                ) : null
              }
            />
          </>
        )}
      </div>
    </IconThemeContext.Provider>
  )
}

const columns = (graph: number) =>
  `${graph}px minmax(200px, 1fr) minmax(110px, 150px) minmax(90px, 160px) 76px`

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-1 items-center justify-center p-6">{children}</div>
}

function notRepo(scm: ScmState) {
  if (scm.kind === 'untrusted')
    return 'Trust this folder in the source control panel to see its history.'
  if (scm.kind === 'no-git') return 'Git wasn’t found on this computer.'
  if (scm.kind === 'loading') return 'Reading the repository…'
  return 'This folder isn’t a git repository.'
}

/**
 * The commits, drawn only as far as they're in sight: a long history scrolls as fast as a
 * short one. The chosen commit's details open under its row (`gap`), pushing the rest down.
 */
function Table({
  tableRef,
  rows,
  layout,
  width,
  head,
  branch,
  refsAt,
  allRefs,
  selected,
  matches,
  current,
  onSelect,
  onKeyDown,
  onMenu,
  gap,
  details,
  footer,
}: {
  tableRef: React.RefObject<HTMLDivElement | null>
  rows: Row[]
  layout: ReturnType<typeof layoutGraph>
  width: number
  head: string | null
  branch: string | null
  refsAt: Map<string, GraphRef[]>
  /** Every branch and tag, for the card over a commit's dot */
  allRefs: GraphRef[]
  selected: string | null
  matches: Set<number>
  current: number | undefined
  onSelect: (hash: string) => void
  onKeyDown: (event: React.KeyboardEvent) => void
  onMenu: OpenMenu
  gap: Gap | null
  details: React.ReactNode
  footer: React.ReactNode
}) {
  const [view, setView] = useState({ top: 0, height: 800 })
  const [hover, setHover] = useState<DotHover | null>(null)
  // Its dot may move or go without a scroll (a refresh, the details closing): so does the card.
  // biome-ignore lint/correctness/useExhaustiveDependencies: cleared whenever the rows or the gap change.
  useEffect(() => setHover(null), [rows, gap?.at, gap?.height])
  useEffect(() => {
    const box = tableRef.current
    if (!box) return
    const update = () => {
      setView({ top: box.scrollTop, height: box.clientHeight })
      // The card stays by its dot: once the dot moves it goes.
      setHover(null)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(box)
    box.addEventListener('scroll', update, { passive: true })
    return () => {
      observer.disconnect()
      box.removeEventListener('scroll', update)
    }
  }, [tableRef])
  const first = Math.max(0, rowAt(view.top, gap) - OVERSCAN)
  const last = Math.min(rows.length, rowAt(view.top + view.height, gap) + 1 + OVERSCAN)
  const template = columns(width)

  return (
    <div ref={tableRef} className="min-h-0 flex-1 overflow-y-auto scroll-stable">
      <div className="relative" style={{ height: tableHeight(rows.length, gap) }}>
        {rows.slice(first, last).map((row, i) => {
          const index = first + i
          const graph = layout.rows[index]
          const worktree = row.hash === WORKTREE
          const refs = refsAt.get(row.hash) ?? []
          return (
            <button
              type="button"
              key={row.hash}
              data-row={row.hash}
              aria-pressed={row.hash === selected}
              onClick={() => onSelect(row.hash)}
              onKeyDown={onKeyDown}
              onContextMenu={(event) => {
                if (worktree) return
                onMenu({ kind: 'commit', hash: row.hash }, event)
              }}
              className={cn(
                'absolute inset-x-0 grid cursor-default items-center text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset',
                row.hash === selected
                  ? 'bg-accent-soft'
                  : index === current
                    ? 'bg-warning-soft'
                    : matches.has(index)
                      ? 'bg-warning-soft/50 hover:bg-hover'
                      : 'hover:bg-hover',
              )}
              style={{
                top: rowTop(index, gap),
                height: ROW_HEIGHT,
                gridTemplateColumns: template,
              }}
            >
              <span className="overflow-hidden">
                {graph && (
                  <GraphCell
                    row={graph}
                    width={width}
                    head={row.hash === head}
                    worktree={worktree}
                    belowWorktree={index === 1 && rows[0]?.hash === WORKTREE}
                    onDot={
                      worktree
                        ? undefined
                        : (dot) => setHover(dot && { hash: row.hash, color: graph.color, dot })
                    }
                  />
                )}
              </span>
              <span className="flex min-w-0 items-center gap-1 pl-2">
                {refs.map((ref) => (
                  <RefLabel
                    key={ref.ref}
                    gitRef={ref}
                    color={graph?.color ?? 0}
                    checkedOut={ref.kind === 'head' && ref.name === branch}
                    onMenu={(event) => onMenu({ kind: 'ref', ref: ref.ref }, event)}
                  />
                ))}
                {!branch && row.hash === head && <RefLabel head color={graph?.color ?? 0} />}
                <span className={cn('min-w-0 truncate', worktree && 'text-muted italic')}>
                  {row.subject}
                </span>
              </span>
              <span className="truncate pl-2 text-small text-muted">
                {worktree ? '' : formatDate(row.date)}
              </span>
              <span className="truncate pl-2 text-small text-muted" title={row.email}>
                {row.author}
              </span>
              <span className="truncate pl-2 font-mono text-caption text-muted">
                {worktree ? '*' : row.hash.slice(0, 7)}
              </span>
            </button>
          )
        })}
        {details}
      </div>
      {hover && <CommitCard key={hover.hash} hover={hover} refs={allRefs} branch={branch} />}
      {footer}
    </div>
  )
}

/** What git is doing for the repo, in words, while it runs. */
const BUSY: Partial<Record<NonNullable<Repo['busy']>, string>> = {
  checkout: 'Checking out…',
  branch: 'Creating the branch…',
  merge: 'Merging…',
  rebase: 'Rebasing…',
  'cherry-pick': 'Cherry-picking…',
  revert: 'Reverting…',
  reset: 'Resetting…',
  tag: 'Adding the tag…',
  delete: 'Deleting…',
  rename: 'Renaming…',
  abort: 'Stopping…',
  continue: 'Continuing…',
  fetch: 'Fetching…',
  pull: 'Pulling…',
  push: 'Pushing…',
  sync: 'Syncing…',
  commit: 'Committing…',
}

/**
 * Under the header: what git is doing, a merge or rebase that stopped for its conflicts (to
 * go on with once they're resolved and staged in Source Control, or to stop), and what the
 * last action said if it failed.
 */
function Banners({ repo }: { repo: Repo }) {
  const busy = repo.busy && BUSY[repo.busy]
  return (
    <>
      {busy && (
        <Banner icon={Spinner} tone="neutral" role="status">
          {busy}
        </Banner>
      )}
      {repo.operation && (
        <Banner
          tone="warning"
          role="status"
          actions={
            <>
              <Button size="sm" disabled={repo.busy !== null} onClick={() => gui.graphAbort()}>
                Abort
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={repo.busy !== null || repo.conflicts.files.length > 0}
                onClick={() => gui.graphContinue()}
              >
                Continue
              </Button>
            </>
          }
        >
          {repo.conflicts.files.length > 0
            ? `${capitalized(repo.operation)} stopped for conflicts. Resolve them and stage the files in Source Control, then continue, or abort to go back.`
            : `${capitalized(repo.operation)} is under way. Continue it, or abort to go back.`}
        </Banner>
      )}
      {repo.error && (
        <Banner
          tone="danger"
          role="alert"
          wrap
          actions={
            <IconButton
              size="sm"
              label="Dismiss"
              icon={X}
              onClick={() => gui.graphDismissError()}
            />
          }
        >
          <span title={repo.error.detail ?? undefined}>{repo.error.message}</span>
        </Banner>
      )}
    </>
  )
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
