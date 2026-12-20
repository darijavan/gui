import {
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  BUBBLE,
  PANEL_SHADOW_MARGIN,
  TAB_ROW_HEIGHT,
  TOOLBAR_HEIGHT,
  TRAFFIC_LIGHTS_INSET,
} from '../../../shared/layout'
import { IS_MAC } from '../../../shared/platform'
import { acceleratorKeys, commandKeyPressed } from '../../../shared/shortcuts'
import {
  fileTree,
  SCM_CODES,
  type ScmDiff,
  type ScmFile,
  type ScmFiles,
  type ScmFolder,
  type ScmGroup,
  type ScmPanelState,
  type ScmState,
  type ScmTreeNode,
} from '../../../shared/source-control'
import {
  CHAT_FORMS,
  type ChatForm,
  PANEL_EDGES,
  type PanelCorner,
  type PanelEdge,
} from '../../../shared/types'
import { Morph } from '../chat/morph'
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
  GitGraph,
  Minus,
  PanelLeft,
  PictureInPicture2,
  Plus,
  RefreshCw,
  Undo2,
  X,
} from '../lib/icons'
import { CORNER_CLASS, DOCKED_CLASS, EDGE_CLASS, RESIZE_STEP } from '../lib/panel-edges'
import { createPostDragClickGuard, dragWithSlop, trackDrag } from '../lib/pointer-drag'
import { SidebarTabs } from '../lib/sidebar-tabs'
import { PanelHeader } from '../lib/surface'
import { useWindowTooltips } from '../lib/tooltips'
import { Button, IconButton, Spinner, TIGHT_HIT_AREA } from '../lib/ui'
import { DiffText } from './diff-text'
import { FileIcon, FolderIcon, IconThemeContext } from './file-icon'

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
    // The repository unchanged (only where the panel is, say), the file list keeps its props
    // and doesn't render again: it can be long, and a morph is running meanwhile.
    const off = gui.onScmPanel((next) =>
      setPanel((had) =>
        had && JSON.stringify(had.scm) === JSON.stringify(next.scm)
          ? { ...next, scm: had.scm }
          : next,
      ),
    )
    void gui.getScm().then((first) => {
      if (live && first) setPanel((had) => had ?? first)
    })
    return () => {
      live = false
      off()
    }
  }, [])

  const side = panel?.side ?? 'right'
  const docked = panel?.docked ?? true
  const content = (
    <>
      <Header panel={panel} docked={docked} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <IconThemeContext.Provider value={panel?.icons ?? 'material'}>
          {panel ? <MemoBody scm={panel.scm} view={panel.view} /> : <Loading />}
        </IconThemeContext.Provider>
      </div>
    </>
  )
  if (docked)
    return (
      <div
        className={cn(
          'group/scm absolute inset-0 flex flex-col border-line-strong bg-raised text-body text-fg',
          side === 'left' ? 'border-r-hairline' : 'border-l-hairline',
        )}
      >
        <ResizeHandle edge={side === 'left' ? 'right' : 'left'} docked />
        {content}
      </div>
    )
  // Floating, the view has a transparent margin around the card for its shadow. The strong
  // hairline is the chat's: the card floats over whatever page the preview shows.
  return (
    <Floating
      form={panel?.form ?? 'panel'}
      corner={panel?.corner ?? { x: 'right', y: 'top' }}
      busy={panel?.scm.kind === 'repo' && panel.scm.busy !== null}
    >
      <div className="group/scm absolute inset-0 flex flex-col overflow-hidden rounded-xl border border-line-strong bg-raised text-body text-fg shadow-panel">
        {content}
      </div>
      {PANEL_EDGES.map((edge) => (
        <ResizeHandle key={edge} edge={edge} />
      ))}
    </Floating>
  )
}

/**
 * The floating panel (`children`), or its bubble once the user has pressed in the page, each at
 * the view's anchored corner, morphing between them as the floating chat does (chat/morph.ts).
 * Main keeps the view the panel's size until told the panel has gone into the bubble. The panel
 * stays mounted meanwhile, so a half-written commit message is still there when it's back.
 */
function Floating({
  form,
  corner,
  busy,
  children,
}: {
  form: ChatForm
  corner: PanelCorner
  busy: boolean
  children: ReactNode
}) {
  const elements = useRef<Partial<Record<ChatForm, HTMLElement | null>>>({})
  const morph = useRef<Morph | null>(null)
  const { x: cornerX, y: cornerY } = corner
  /** The bubble stays drawn while the panel grows back out of it. */
  const [bubbleDrawn, setBubbleDrawn] = useState(form === 'bubble')
  /**
   * The panel has gone into the bubble: it's out of rendering, so the view shrinking around the
   * bubble doesn't lay its file list out again at the bubble's size (it keeps its state).
   */
  const [panelGone, setPanelGone] = useState(form === 'bubble')
  useLayoutEffect(() => {
    if (form === 'bubble') setBubbleDrawn(true)
    else setPanelGone(false)
    // The keyboard moves on from the form going away, now inert, to the one taking its place.
    const active = document.activeElement
    const left = CHAT_FORMS.some(
      (each) => each !== form && elements.current[each]?.contains(active),
    )
    if (left && document.hasFocus()) {
      // Back in the panel, the commit message, if there is one, rather than the first button.
      const layer = elements.current[form]
      const next =
        (form === 'panel' && layer?.querySelector<HTMLElement>('textarea')) ||
        layer?.querySelector<HTMLElement>('button')
      next?.focus({ preventScroll: true })
    }
    morph.current ??= new Morph(form, {
      element: (each) => elements.current[each] ?? null,
      gone: (shown) => {
        if (shown === 'panel') setBubbleDrawn(false)
        else setPanelGone(true)
        gui.scmMorphed(shown)
      },
    })
    morph.current.to(form, { x: cornerX, y: cornerY })
  }, [form, cornerX, cornerY])
  useEffect(() => () => morph.current?.stop(), [])

  const layer = (each: ChatForm) => ({
    ref: (el: HTMLElement | null) => {
      elements.current[each] = el
    },
    inert: each !== form,
  })
  return (
    <div className="relative h-dvh">
      <div
        {...layer('panel')}
        className={cn('absolute', form !== 'panel' && 'pointer-events-none')}
        style={{
          inset: PANEL_SHADOW_MARGIN,
          contentVisibility: form === 'bubble' && panelGone ? 'hidden' : undefined,
        }}
      >
        {children}
      </div>
      {(form === 'bubble' || bubbleDrawn) && (
        <div
          {...layer('bubble')}
          className={cn('absolute', form !== 'bubble' && 'pointer-events-none')}
          style={{
            [corner.x]: PANEL_SHADOW_MARGIN,
            [corner.y]: PANEL_SHADOW_MARGIN,
            width: BUBBLE.width,
            height: BUBBLE.height,
          }}
        >
          <Bubble busy={busy} />
        </div>
      )}
    </div>
  )
}

/** How far the pointer moves before pressing the bubble drags it instead of clicking it. */
const BUBBLE_DRAG_SLOP = 5

/**
 * The floating panel tucked away: clicking it brings the panel back; dragging it moves it to
 * another corner, as the chat's bubble does.
 */
function Bubble({ busy }: { busy: boolean }) {
  /** A drag just ended: the click that follows its pointerup doesn't open the panel. */
  const clickGuard = useRef<ReturnType<typeof createPostDragClickGuard> | null>(null)
  clickGuard.current ??= createPostDragClickGuard()
  useEffect(() => () => clickGuard.current?.dispose(), [])
  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return
    const button = event.currentTarget
    const guard = clickGuard.current
    guard?.reset()
    const { screenX, screenY, clientX, clientY } = event
    gui.scmGrab({ screenX, screenY, clientX, clientY })
    const gate = dragWithSlop(
      BUBBLE_DRAG_SLOP,
      (dx, dy) => {
        guard?.arm()
        gui.scmDrag(dx, dy)
      },
      (velocity, dragged) => {
        gui.scmEndDrag(velocity)
        if (!dragged) return
        // Off the bubble, so Space or Enter afterwards doesn't open the panel.
        button.blur()
        guard?.release()
      },
    )
    trackDrag(event, gate.move, gate.end)
  }
  return (
    <button
      type="button"
      aria-label="Show source control"
      title="Show source control"
      onPointerDown={onPointerDown}
      onClick={(event) => {
        if (!clickGuard.current?.shouldSuppress(event.detail)) gui.scmExpand()
      }}
      // Floats over the page like the chat's bubble: the same strong hairline and shadow.
      className="flex size-full cursor-grab items-center justify-center rounded-full border border-line-strong bg-raised text-muted shadow-panel transition-colors hover:text-fg hover:tint active:cursor-grabbing"
    >
      {busy ? <Spinner size="md" /> : <GitBranch className="size-4" aria-hidden="true" />}
    </button>
  )
}

/**
 * Dragging the header moves the floating panel; letting go throws it into a corner, or at
 * the window's edge docks it there. The sidebar's header, pulled a little, comes off as the
 * floating panel and drags on as it (main decides, `grab`); just pressed, it's a click.
 */
function onDragStart(event: ReactPointerEvent<HTMLElement>) {
  if (event.button !== 0 || (event.target as HTMLElement).closest('button, input')) return
  const { screenX, screenY, clientX, clientY } = event
  gui.scmGrab({ screenX, screenY, clientX, clientY })
  trackDrag(
    event,
    (dx, dy) => gui.scmDrag(dx, dy),
    (velocity) => gui.scmEndDrag(velocity),
  )
}

function Header({ panel, docked }: { panel: ScmPanelState | null; docked: boolean }) {
  const repo = panel?.scm.kind === 'repo' ? panel.scm : null
  const [naming, setNaming] = useState(false)
  return (
    <>
      <PanelHeader
        onPointerDown={onDragStart}
        className="cursor-grab active:cursor-grabbing"
        // Docked, it's level with the window's title bar: as tall as the toolbar, or the tab
        // row beside it, with the traffic lights at its start on a Mac.
        style={
          docked
            ? {
                height: panel?.tabRow ? TAB_ROW_HEIGHT : TOOLBAR_HEIGHT,
                paddingLeft: panel?.trafficLights ? TRAFFIC_LIGHTS_INSET : undefined,
              }
            : undefined
        }
        actions={
          <span className="flex cursor-default items-center gap-0.5">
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
                  label="Open Git Graph"
                  icon={GitGraph}
                  onClick={() => gui.openGitGraph()}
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
              label={docked ? 'Show as floating panel' : 'Show as sidebar'}
              // What it turns the panel into: a floating panel, or the sidebar.
              icon={docked ? PictureInPicture2 : PanelLeft}
              onClick={() => gui.scmToggleDock()}
            />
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
          {panel?.grouped && docked ? (
            <SidebarTabs active="scm" />
          ) : (
            <h2 className="shrink-0 font-medium">Source Control</h2>
          )}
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

type View = ScmPanelState['view']

const MemoBody = memo(Body)

function Body({ scm, view }: { scm: ScmState; view: View }) {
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
      return <RepoView repo={scm} view={view} />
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

function RepoView({ repo, view }: { repo: Repo; view: View }) {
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
        <Group
          group="conflicts"
          title="Merge Changes"
          files={repo.conflicts}
          busy={repo.busy}
          view={view}
        />
      )}
      {repo.staged.files.length > 0 && (
        <Group
          group="staged"
          title="Staged Changes"
          files={repo.staged}
          busy={repo.busy}
          view={view}
        />
      )}
      {(repo.changes.files.length > 0 || !empty) && (
        <Group group="changes" title="Changes" files={repo.changes} busy={repo.busy} view={view} />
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
  view,
}: {
  group: ScmGroup
  title: string
  files: ScmFiles
  busy: Repo['busy']
  view: View
}) {
  const [open, setOpen] = useState(true)
  const tree = useMemo(() => (view === 'tree' ? fileTree(files.files) : null), [view, files])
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
          {tree ? (
            <TreeNodes nodes={tree} depth={0} group={group} busy={busy} />
          ) : (
            files.files.map((file) => (
              <FileRow key={fileKey(file)} file={file} group={group} busy={busy} />
            ))
          )}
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

const fileKey = (file: ScmFile) => `${file.from ?? ''}\0${file.path}`

/** Each level of the tree, in px: VS Code's default indent. */
const INDENT = 12
/** Where the first level's chevron starts: one level in from its group's */
const TREE_START = 16

/** A folder's or file's row starts here: after the levels above it. */
const rowStart = (depth: number) => TREE_START + depth * INDENT

function TreeNodes({
  nodes,
  depth,
  group,
  busy,
}: {
  nodes: ScmTreeNode[]
  depth: number
  group: ScmGroup
  busy: Repo['busy']
}) {
  return nodes.map((node) =>
    node.kind === 'folder' ? (
      <FolderRow key={node.path} folder={node} depth={depth} group={group} busy={busy} />
    ) : (
      <FileRow key={fileKey(node.file)} file={node.file} group={group} busy={busy} depth={depth} />
    ),
  )
}

function FolderRow({
  folder,
  depth,
  group,
  busy,
}: {
  folder: ScmFolder
  depth: number
  group: ScmGroup
  busy: Repo['busy']
}) {
  const [open, setOpen] = useState(true)
  const tone = folderTone(folder)
  return (
    <li className="flex flex-col">
      <div
        className="group/row flex h-6 items-center gap-1 pr-1.5 hover:bg-hover"
        style={{ paddingLeft: rowStart(depth) }}
      >
        <button
          type="button"
          aria-expanded={open}
          title={folder.path}
          className="flex min-w-0 flex-1 items-center gap-1 self-stretch text-left outline-none"
          onClick={() => setOpen(!open)}
        >
          {open ? (
            <ChevronDown className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
          )}
          <FolderIcon name={folder.name} open={open} />
          <span className="truncate">{folder.name}</span>
        </button>
        <FileActions group={group} paths={folder.paths} disabled={!!busy} />
        <span
          className={cn('flex w-3 shrink-0 justify-center', tone)}
          title="Has changes"
          aria-hidden="true"
        >
          <span className="size-1.5 rounded-full bg-current opacity-80" />
        </span>
      </div>
      {open && (
        <ul className="relative">
          {/* The level's guide, under its folder's chevron, while the pointer is in the panel */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 w-px bg-line opacity-0 transition-opacity group-hover/scm:opacity-100"
            style={{ left: rowStart(depth) + 7 }}
          />
          <TreeNodes nodes={folder.children} depth={depth + 1} group={group} busy={busy} />
        </ul>
      )}
    </li>
  )
}

/** A folder's dot takes the color of the change that matters most in it. */
function folderTone(folder: ScmFolder): string {
  const codes = new Set<string>()
  const visit = (node: ScmTreeNode) => {
    if (node.kind === 'file') codes.add(node.file.code)
    else node.children.forEach(visit)
  }
  visit(folder)
  if (codes.has('U')) return SCM_CODES.U.tone
  if (codes.has('M') || codes.has('T')) return SCM_CODES.M.tone
  if (codes.has('D') && !codes.has('A') && !codes.has('?')) return SCM_CODES.D.tone
  if ([...codes].every((code) => code === 'A' || code === '?')) return SCM_CODES.A.tone
  return SCM_CODES.R.tone
}

function FileRow({
  file,
  group,
  busy,
  depth,
}: {
  file: ScmFile
  group: ScmGroup
  busy: Repo['busy']
  /** Its level in the tree view; the list view has none, and shows its folder instead */
  depth?: number
}) {
  const [open, setOpen] = useState(false)
  const slash = file.path.lastIndexOf('/')
  const name = file.path.slice(slash + 1)
  const dir = depth === undefined && slash >= 0 ? file.path.slice(0, slash) : ''
  const code = SCM_CODES[file.code]
  return (
    <li className="flex flex-col">
      <div
        className="group/row flex h-6 items-center gap-1 pr-1.5 hover:bg-hover"
        // In the tree, a file lines up with its folder's name, past where a chevron would be.
        style={{ paddingLeft: depth === undefined ? 20 : rowStart(depth) + 18 }}
      >
        <button
          type="button"
          aria-expanded={open}
          title={file.from ? `${file.from} → ${file.path}` : file.path}
          className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch text-left outline-none"
          onClick={() => setOpen(!open)}
        >
          <FileIcon name={name} />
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
  return <DiffText diff={diff} className="mx-2 mb-1" />
}

/**
 * An invisible handle that resizes the panel; main keeps it inside the window. The sidebar's
 * edge toward the canvas, and the floating panel's left and top edges, are also separators the
 * keyboard reaches, whose arrow keys resize it; the rest are for the pointer.
 */
function ResizeHandle({ edge, docked = false }: { edge: PanelEdge; docked?: boolean }) {
  const keyboard = docked || edge === 'left' || edge === 'top'
  const sideways = edge === 'left' || edge === 'right'
  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    // No text selection or focus change while dragging.
    event.preventDefault()
    trackDrag(
      event,
      (dx, dy) => gui.scmResize(edge, dx, dy),
      () => gui.scmEndResize(),
    )
  }
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const moves: Record<string, [number, number]> = sideways
      ? { ArrowLeft: [-RESIZE_STEP, 0], ArrowRight: [RESIZE_STEP, 0] }
      : { ArrowUp: [0, -RESIZE_STEP], ArrowDown: [0, RESIZE_STEP] }
    const move = moves[event.key]
    if (!move) return
    event.preventDefault()
    gui.scmResize(edge, ...move)
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> can't hold the keyboard to resize.
    <div
      role="separator"
      tabIndex={keyboard ? 0 : undefined}
      aria-hidden={keyboard ? undefined : true}
      aria-label={keyboard ? 'Resize source control' : undefined}
      aria-orientation={keyboard ? (sideways ? 'vertical' : 'horizontal') : undefined}
      aria-valuenow={
        keyboard ? Math.round(sideways ? window.innerWidth : window.innerHeight) : undefined
      }
      onKeyDown={keyboard ? onKeyDown : undefined}
      onKeyUp={keyboard ? () => gui.scmEndResize() : undefined}
      onPointerDown={onPointerDown}
      className={cn(
        'absolute z-sticky outline-none after:absolute after:opacity-0 after:transition-opacity hover:after:opacity-70 focus-visible:after:opacity-100',
        docked
          ? edge === 'left'
            ? DOCKED_CLASS.replaceAll('right-0', 'left-0')
            : DOCKED_CLASS
          : EDGE_CLASS[edge],
        edge.includes('-') ? CORNER_CLASS : 'after:bg-muted',
      )}
    />
  )
}
