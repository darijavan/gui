import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from 'react'
import { TAB_ROW_HEIGHT, TOOLBAR_HEIGHT, TRAFFIC_LIGHTS_INSET } from '../../../shared/layout'
import { IS_MAC } from '../../../shared/platform'
import { acceleratorKeys, commandKeyPressed } from '../../../shared/shortcuts'
import {
  SCM_CODES,
  type ScmDiff,
  type ScmFile,
  type ScmFiles,
  type ScmGroup,
  type ScmPanelState,
  type ScmState,
} from '../../../shared/source-control'
import { gui } from '../lib/api'
import { cn } from '../lib/cn'
import { Input, Textarea } from '../lib/field'
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  CloudUpload,
  Ellipsis,
  GitBranch,
  Minus,
  Plus,
  RefreshCw,
  Undo2,
  X,
} from '../lib/icons'
import { trackDrag } from '../lib/pointer-drag'
import { PanelHeader } from '../lib/surface'
import { useWindowTooltips } from '../lib/tooltips'
import { Button, IconButton, Spinner, TIGHT_HIT_AREA } from '../lib/ui'

type Repo = Extract<ScmState, { kind: 'repo' }>

const COMMIT_KEYS = acceleratorKeys('CmdOrCtrl+Enter').join(IS_MAC ? '' : '+')

/**
 * The source control sidebar: the project's git repository as VS Code's Source Control view
 * shows it. Main runs git (main/source-control.ts) and tells this page what it found; every
 * action here is a message back to it.
 */
export function SourceControlPanel() {
  useWindowTooltips()
  const [panel, setPanel] = useState<ScmPanelState | null>(null)
  useEffect(() => {
    let live = true
    const off = gui.onScmPanel((next) => setPanel(next))
    void gui.getScm().then((first) => {
      if (live && first) setPanel((had) => had ?? first)
    })
    return () => {
      live = false
      off()
    }
  }, [])

  const side = panel?.side ?? 'right'
  return (
    <div
      className={cn(
        'group/scm absolute inset-0 flex flex-col border-line-strong bg-raised text-body text-fg',
        side === 'left' ? 'border-r-hairline' : 'border-l-hairline',
      )}
    >
      <ResizeHandle side={side} />
      <Header panel={panel} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {panel ? <Body scm={panel.scm} /> : <Loading />}
      </div>
    </div>
  )
}

function Header({ panel }: { panel: ScmPanelState | null }) {
  const repo = panel?.scm.kind === 'repo' ? panel.scm : null
  const [naming, setNaming] = useState(false)
  return (
    <>
      <PanelHeader
        className="drag"
        style={{
          height: panel?.tabRow ? TAB_ROW_HEIGHT : TOOLBAR_HEIGHT,
          paddingLeft: panel?.trafficLights ? TRAFFIC_LIGHTS_INSET : undefined,
        }}
        actions={
          <span className="no-drag flex items-center gap-0.5">
            {repo && (
              <>
                <IconButton
                  className={TIGHT_HIT_AREA}
                  size="sm"
                  label="Refresh"
                  icon={RefreshCw}
                  loading={repo.busy === 'refresh'}
                  onClick={() => gui.scmRefresh()}
                />
                <IconButton
                  className={TIGHT_HIT_AREA}
                  size="sm"
                  label="More Actions"
                  icon={Ellipsis}
                  aria-haspopup="menu"
                  onClick={(event) => {
                    const box = event.currentTarget.getBoundingClientRect()
                    gui.scmMoreMenu({ x: Math.round(box.left), y: Math.round(box.bottom + 4) })
                  }}
                />
              </>
            )}
            <IconButton
              className={TIGHT_HIT_AREA}
              size="sm"
              label="Hide Source Control"
              shortcut="toggleSourceControl"
              icon={X}
              onClick={() => gui.toggleSourceControl()}
            />
          </span>
        }
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <h2 className="shrink-0 font-medium">Source Control</h2>
          {repo && <BranchButton repo={repo} onCreate={() => setNaming(true)} />}
        </div>
      </PanelHeader>
      {naming && repo && <NewBranch onDone={() => setNaming(false)} />}
    </>
  )
}

/** The checked-out branch; it opens main's menu of branches to switch to, or to create one. */
function BranchButton({ repo, onCreate }: { repo: Repo; onCreate: () => void }) {
  const name = repo.branch ?? (repo.head ? `${repo.head} (detached)` : 'No commits')
  const busy = repo.busy === 'checkout' || repo.busy === 'branch'
  return (
    <Button
      variant="ghost"
      size="sm"
      icon={GitBranch}
      loading={busy}
      className="no-drag min-w-0 font-mono"
      title={`${name}: switch branches`}
      aria-haspopup="menu"
      onClick={async (event) => {
        const box = event.currentTarget.getBoundingClientRect()
        const choice = await gui.scmBranchMenu({
          x: Math.round(box.left),
          y: Math.round(box.bottom + 4),
        })
        if (choice === 'create') onCreate()
      }}
    >
      {name}
    </Button>
  )
}

/** Names a new branch, made from HEAD and checked out. */
function NewBranch({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('')
  const create = () => {
    const trimmed = name.trim()
    if (trimmed) gui.scmCreateBranch(trimmed)
    onDone()
  }
  return (
    <div className="flex items-center gap-1 border-b-hairline border-line px-2 py-1.5">
      <Input
        mono
        autoFocus
        aria-label="New branch name"
        placeholder="New branch name"
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') create()
          else if (event.key === 'Escape') onDone()
        }}
        onBlur={onDone}
      />
    </div>
  )
}

function Body({ scm }: { scm: ScmState }) {
  switch (scm.kind) {
    case 'loading':
      return <Loading />
    case 'untrusted':
      return (
        <Notice
          title="Trust this folder to use source control"
          text="Git can run the project's own code, such as its hooks. Gui runs git here only once you trust the folder."
          action={
            <Button variant="primary" onClick={() => gui.scmTrust()}>
              Trust Folder…
            </Button>
          }
        />
      )
    case 'no-git':
      return (
        <Notice
          title="Git isn't installed"
          text="Install Git, then refresh, to see this project's changes here."
          action={<Button onClick={() => gui.scmRefresh()}>Refresh</Button>}
        />
      )
    case 'no-repo':
      return (
        <Notice
          title="No repository"
          text="This folder isn't in a git repository."
          action={<Button onClick={() => gui.scmRefresh()}>Refresh</Button>}
        />
      )
    case 'repo':
      return <RepoView repo={scm} />
  }
}

function Loading() {
  return (
    <div className="flex items-center gap-2 px-3 py-3 text-muted">
      <Spinner /> Reading the repository…
    </div>
  )
}

function Notice({ title, text, action }: { title: string; text: string; action: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 px-3 py-3">
      <p className="font-medium">{title}</p>
      <p className="text-small text-muted">{text}</p>
      {action}
    </div>
  )
}

function RepoView({ repo }: { repo: Repo }) {
  const empty =
    !repo.staged.files.length && !repo.changes.files.length && !repo.conflicts.files.length
  return (
    <div className="flex flex-col pb-3">
      <CommitBox repo={repo} />
      {repo.error && <ErrorBanner error={repo.error} />}
      {repo.operation && (
        <p className="mx-2 mb-1 rounded-md bg-warning-soft px-2 py-1.5 text-small text-fg">
          {`There's ${repo.operation} under way. Resolve its conflicts, stage them, and commit to finish it.`}
        </p>
      )}
      {repo.conflicts.files.length > 0 && (
        <Group group="conflicts" title="Merge Changes" files={repo.conflicts} busy={repo.busy} />
      )}
      {repo.staged.files.length > 0 && (
        <Group group="staged" title="Staged Changes" files={repo.staged} busy={repo.busy} />
      )}
      {(repo.changes.files.length > 0 || !empty) && (
        <Group group="changes" title="Changes" files={repo.changes} busy={repo.busy} />
      )}
      {empty && <p className="px-3 py-2 text-small text-muted">No changes.</p>}
    </div>
  )
}

/** The commit message, Commit, and Sync or Publish under them, as in VS Code. */
function CommitBox({ repo }: { repo: Repo }) {
  const [message, setMessage] = useState('')
  const committing = repo.busy === 'commit'
  // The message stays until the commit it was for is done; a failed one keeps it.
  const sent = useRef<string | null>(null)
  useEffect(() => {
    if (committing || sent.current === null) return
    if (!repo.error) setMessage((now) => (now === sent.current ? '' : now))
    sent.current = null
  }, [committing, repo.error])

  const canCommit = message.trim().length > 0 && !repo.busy
  const commit = () => {
    if (!canCommit) return
    sent.current = message
    gui.scmCommit(message)
  }
  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && commandKeyPressed(event)) {
      event.preventDefault()
      commit()
    }
  }
  return (
    <div className="flex flex-col gap-1.5 px-2 pt-2 pb-2">
      <Textarea
        aria-label="Commit message"
        placeholder={`Message (${COMMIT_KEYS} to commit${repo.branch ? ` on "${repo.branch}"` : ''})`}
        rows={2}
        className="max-h-40 min-h-12 field-sizing-content"
        value={message}
        onChange={(event) => setMessage(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <Button
        variant="primary"
        icon={Check}
        loading={committing}
        disabled={!canCommit}
        className="w-full justify-center"
        onClick={commit}
      >
        Commit
      </Button>
      <SyncButton repo={repo} />
    </div>
  )
}

/** Sync Changes with what's to pull and push, or Publish Branch for one with no upstream. */
function SyncButton({ repo }: { repo: Repo }) {
  if (!repo.branch || !repo.hasRemote) return null
  const remoteBusy =
    repo.busy === 'sync' || repo.busy === 'push' || repo.busy === 'pull' || repo.busy === 'fetch'
  if (!repo.upstream) {
    return (
      <Button
        icon={CloudUpload}
        loading={remoteBusy}
        disabled={!!repo.busy}
        className="w-full justify-center"
        onClick={() => gui.scmPublish()}
      >
        Publish Branch
      </Button>
    )
  }
  if (!repo.ahead && !repo.behind) return null
  return (
    <Button
      icon={RefreshCw}
      loading={remoteBusy}
      disabled={!!repo.busy}
      className="w-full justify-center"
      title={`Pull ${repo.behind} and push ${repo.ahead} commits with ${repo.upstream}`}
      onClick={() => gui.scmSync()}
    >
      <span className="flex items-center gap-1.5">
        Sync Changes
        {repo.behind > 0 && (
          <span className="flex items-center tabular-nums">
            {repo.behind}
            <ArrowDown className="size-3" aria-label="to pull" />
          </span>
        )}
        {repo.ahead > 0 && (
          <span className="flex items-center tabular-nums">
            {repo.ahead}
            <ArrowUp className="size-3" aria-label="to push" />
          </span>
        )}
      </span>
    </Button>
  )
}

function ErrorBanner({ error }: { error: NonNullable<Repo['error']> }) {
  const [open, setOpen] = useState(false)
  return (
    <div
      role="alert"
      className="mx-2 mb-1 flex flex-col gap-1 rounded-md bg-danger-soft px-2 py-1.5"
    >
      <div className="flex items-start gap-1">
        <p className="min-w-0 flex-1 text-small break-words text-danger">{error.message}</p>
        <IconButton size="xs" label="Dismiss" icon={X} onClick={() => gui.scmDismissError()} />
      </div>
      {error.detail && (
        <>
          <button
            type="button"
            className="self-start text-caption text-muted hover:text-fg"
            onClick={() => setOpen(!open)}
          >
            {open ? 'Hide git output' : 'Show git output'}
          </button>
          {open && (
            <pre className="max-h-48 overflow-auto font-mono text-caption whitespace-pre-wrap text-fg">
              {error.detail}
            </pre>
          )}
        </>
      )}
    </div>
  )
}

/** Shown while the pointer is over the row or the keyboard is in it. */
const ROW_ACTIONS =
  'flex shrink-0 items-center opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100'

function Group({
  group,
  title,
  files,
  busy,
}: {
  group: ScmGroup
  title: string
  files: ScmFiles
  busy: Repo['busy']
}) {
  const [open, setOpen] = useState(true)
  const paths = files.files.map((file) => file.path)
  const count = files.files.length + files.more
  return (
    <section className="flex flex-col">
      <div className="group/row flex h-7 items-center gap-1 pr-1.5 pl-1 hover:bg-hover">
        <button
          type="button"
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1 self-stretch text-left text-caption font-semibold tracking-wide text-muted uppercase outline-none"
          onClick={() => setOpen(!open)}
        >
          {open ? (
            <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span className="truncate">{title}</span>
        </button>
        {paths.length > 0 && <FileActions group={group} paths={paths} all disabled={!!busy} />}
        <span className="min-w-5 rounded-full bg-fill px-1.5 text-center text-caption tabular-nums text-muted">
          {count}
        </span>
      </div>
      {open && (
        <ul>
          {files.files.map((file) => (
            <FileRow
              key={`${file.from ?? ''}\0${file.path}`}
              file={file}
              group={group}
              busy={busy}
            />
          ))}
          {files.more > 0 && (
            <li className="px-6 py-1 text-small text-muted">{`${files.more} more not shown`}</li>
          )}
        </ul>
      )}
    </section>
  )
}

/** Stage, unstage and discard, for a file or (`all`) for its whole group. */
function FileActions({
  group,
  paths,
  all = false,
  disabled,
}: {
  group: ScmGroup
  paths: string[]
  all?: boolean
  disabled: boolean
}) {
  const target = { group, paths }
  const what = all ? 'All Changes' : 'Changes'
  return (
    <span className={ROW_ACTIONS}>
      {group !== 'staged' && (
        <IconButton
          size="xs"
          label={`Discard ${what}`}
          icon={Undo2}
          disabled={disabled}
          onClick={(event) => {
            event.stopPropagation()
            gui.scmDiscard(target)
          }}
        />
      )}
      {group === 'staged' ? (
        <IconButton
          size="xs"
          label={`Unstage ${what}`}
          icon={Minus}
          disabled={disabled}
          onClick={(event) => {
            event.stopPropagation()
            gui.scmUnstage(target)
          }}
        />
      ) : (
        <IconButton
          size="xs"
          label={`Stage ${what}`}
          icon={Plus}
          disabled={disabled}
          onClick={(event) => {
            event.stopPropagation()
            gui.scmStage(target)
          }}
        />
      )}
    </span>
  )
}

function FileRow({ file, group, busy }: { file: ScmFile; group: ScmGroup; busy: Repo['busy'] }) {
  const [open, setOpen] = useState(false)
  const slash = file.path.lastIndexOf('/')
  const name = file.path.slice(slash + 1)
  const dir = slash >= 0 ? file.path.slice(0, slash) : ''
  const code = SCM_CODES[file.code]
  return (
    <li className="flex flex-col">
      <div className="group/row flex h-6 items-center gap-1 pr-1.5 pl-5 hover:bg-hover">
        <button
          type="button"
          aria-expanded={open}
          title={file.from ? `${file.from} → ${file.path}` : file.path}
          className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch text-left outline-none"
          onClick={() => setOpen(!open)}
        >
          <span className={cn('truncate', file.code === 'D' && 'line-through')}>{name}</span>
          {dir && <span className="min-w-0 truncate text-small text-subtle">{dir}</span>}
        </button>
        <FileActions group={group} paths={[file.path]} disabled={!!busy} />
        <span
          className={cn('w-3 shrink-0 text-center font-mono text-small font-semibold', code.tone)}
          title={code.word}
        >
          {code.letter}
        </span>
      </div>
      {open && <DiffView path={file.path} group={group} version={busy} />}
    </li>
  )
}

/** A file's diff, drawn under its row; read again once git finishes something. */
function DiffView({ path, group, version }: { path: string; group: ScmGroup; version: unknown }) {
  const [diff, setDiff] = useState<ScmDiff | null | 'loading'>('loading')
  useEffect(() => {
    if (version) return
    let live = true
    void gui.scmDiff(path, group).then((next) => {
      if (live) setDiff(next)
    })
    return () => {
      live = false
    }
  }, [path, group, version])

  if (diff === 'loading')
    return (
      <div className="px-6 py-1">
        <Spinner />
      </div>
    )
  if (!diff) return <p className="px-6 py-1 text-small text-muted">No diff to show.</p>
  if (diff.binary) return <p className="px-6 py-1 text-small text-muted">Binary file.</p>
  if (!diff.text) return <p className="px-6 py-1 text-small text-muted">No changes in its text.</p>
  return (
    <div className="mx-2 mb-1 overflow-x-auto rounded-md border-hairline border-line bg-surface">
      <pre className="min-w-fit py-1 font-mono text-caption leading-4">
        {diff.text.split('\n').map((line, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a diff's lines are fixed for this render.
          <div key={i} className={cn('px-2 whitespace-pre', lineTone(line))}>
            {line || ' '}
          </div>
        ))}
      </pre>
      {diff.truncated && (
        <p className="border-t-hairline border-line px-2 py-1 text-caption text-muted">
          The diff is too long to show in full.
        </p>
      )}
    </div>
  )
}

function lineTone(line: string): string {
  if (line.startsWith('@@')) return 'text-accent-text bg-accent-soft'
  if (line.startsWith('+')) return 'bg-success-soft text-fg'
  if (line.startsWith('-')) return 'bg-danger-soft text-fg'
  if (line.startsWith('\\')) return 'text-subtle'
  return 'text-muted'
}

const RESIZE_STEP = 16

/** The sidebar's edge toward the canvas, which resizes it, by pointer or arrow keys. */
function ResizeHandle({ side }: { side: 'left' | 'right' }) {
  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    trackDrag(
      event,
      (dx) => gui.scmResize(dx),
      () => gui.scmEndResize(),
    )
  }
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const dx =
      event.key === 'ArrowLeft' ? -RESIZE_STEP : event.key === 'ArrowRight' ? RESIZE_STEP : 0
    if (!dx) return
    event.preventDefault()
    gui.scmResize(dx)
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> can't hold the keyboard to resize.
    <div
      role="separator"
      tabIndex={0}
      aria-label="Resize source control"
      aria-orientation="vertical"
      aria-valuenow={Math.round(window.innerWidth)}
      onKeyDown={onKeyDown}
      onKeyUp={() => gui.scmEndResize()}
      onPointerDown={onPointerDown}
      className={cn(
        'absolute inset-y-0 z-sticky w-1.5 cursor-ew-resize outline-none after:absolute after:inset-y-0 after:w-px after:bg-muted after:opacity-0 after:transition-opacity hover:after:opacity-70 focus-visible:after:opacity-100',
        side === 'left' ? 'right-0 after:right-0' : 'left-0 after:left-0',
      )}
    />
  )
}
