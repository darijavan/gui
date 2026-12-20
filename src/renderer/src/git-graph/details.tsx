import { useEffect, useMemo, useState } from 'react'
import {
  type CommitDetails,
  type GraphCommit,
  type GraphDiff,
  type GraphFile,
  type GraphRef,
  WORKTREE,
} from '../../../shared/git-graph'
import {
  fileTree,
  SCM_CODES,
  type ScmDiff,
  type ScmFile,
  type ScmFolder,
  type ScmGroup,
  type ScmState,
  type ScmTreeNode,
} from '../../../shared/source-control'
import { gui } from '../lib/api'
import { cn } from '../lib/cn'
import { ChevronDown, ChevronRight, List, ListTree, X } from '../lib/icons'
import { trackDrag } from '../lib/pointer-drag'
import { IconButton, Spinner } from '../lib/ui'
import { DiffText } from '../source-control/diff-text'
import { FileIcon, FolderIcon } from '../source-control/file-icon'
import type { OpenMenu } from './app'
import { formatDate } from './format'
import { RefLabel } from './ref-label'

type Repo = Extract<ScmState, { kind: 'repo' }>

/** How the changed files are drawn: in their folders, or one row each */
export type FilesView = 'tree' | 'list'

/**
 * The chosen commit, open under its row in the graph as VS Code's Git Graph has it: who made
 * it and when, its whole message, and the files it changed, each opening to its diff. For
 * Uncommitted Changes, the files the source control panel lists. Its bottom edge drags to
 * resize it.
 */
export function Details({
  row,
  color,
  repo,
  refs,
  branch,
  top,
  height,
  onResize,
  view,
  onView,
  onSelect,
  onMenu,
  listed,
  onClose,
}: {
  row: GraphCommit
  /** Its lane's color, for its labels */
  color: number
  repo: Repo
  refs: GraphRef[]
  branch: string | null
  /** Where it starts down the table: under its commit's row */
  top: number
  height: number
  onResize: (height: number) => void
  view: FilesView
  onView: (view: FilesView) => void
  onSelect: (hash: string) => void
  onMenu: OpenMenu
  /** The commit is in the graph, to choose it there */
  listed: (hash: string) => boolean
  onClose: () => void
}) {
  const worktree = row.hash === WORKTREE
  return (
    <section
      aria-label={worktree ? 'Uncommitted changes' : `Commit ${row.hash.slice(0, 7)}`}
      // Set off from the commits around it by a firmer line each side, which light mode's close
      // surfaces need.
      className="absolute inset-x-0 flex border-t-hairline border-b-hairline border-line-strong bg-surface"
      style={{ top, height }}
    >
      <div
        aria-hidden="true"
        className="absolute inset-x-0 -bottom-1 z-sticky h-2 cursor-row-resize"
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.preventDefault()
          let at = height
          trackDrag(
            event,
            (_dx, dy) => {
              at += dy
              onResize(at)
            },
            () => undefined,
          )
        }}
      />
      {worktree ? (
        <Uncommitted repo={repo} view={view} />
      ) : (
        <Commit
          hash={row.hash}
          color={color}
          refs={refs}
          branch={branch}
          view={view}
          onSelect={onSelect}
          onMenu={onMenu}
          listed={listed}
        />
      )}
      <div className="flex shrink-0 flex-col items-center gap-1 border-l-hairline border-line p-1">
        <IconButton size="sm" label="Close details" icon={X} onClick={onClose} />
        <IconButton
          size="sm"
          label="View as tree"
          icon={ListTree}
          pressed={view === 'tree'}
          onClick={() => onView('tree')}
        />
        <IconButton
          size="sm"
          label="View as list"
          icon={List}
          pressed={view === 'list'}
          onClick={() => onView('list')}
        />
      </div>
    </section>
  )
}

function Commit({
  hash,
  color,
  refs,
  branch,
  view,
  onSelect,
  onMenu,
  listed,
}: {
  hash: string
  color: number
  refs: GraphRef[]
  branch: string | null
  view: FilesView
  onSelect: (hash: string) => void
  onMenu: OpenMenu
  listed: (hash: string) => boolean
}) {
  const [details, setDetails] = useState<CommitDetails | null | 'loading'>('loading')
  useEffect(() => {
    let live = true
    void gui.graphCommit(hash).then((next) => {
      if (live) setDetails(next)
    })
    return () => {
      live = false
    }
  }, [hash])

  if (details === 'loading')
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    )
  if (!details)
    return (
      <p className="flex-1 p-4 text-muted">
        This commit can’t be read. It may be gone from the repository.
      </p>
    )
  const sameCommitter =
    details.committer === details.author && details.committerEmail === details.email
  return (
    <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(280px,2fr)_3fr]">
      <div className="min-h-0 overflow-y-auto border-r-hairline border-line p-4 pr-3 scroll-stable">
        {refs.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1">
            {refs.map((ref) => (
              <RefLabel
                key={ref.ref}
                gitRef={ref}
                color={color}
                checkedOut={ref.kind === 'head' && ref.name === branch}
                onMenu={(event) => onMenu({ kind: 'ref', ref: ref.ref }, event)}
              />
            ))}
          </div>
        )}
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-small">
          <dt className="text-muted">Commit</dt>
          <dd className="font-mono text-caption select-text break-all">{details.hash}</dd>
          <dt className="text-muted">{details.parents.length > 1 ? 'Parents' : 'Parent'}</dt>
          <dd className="flex flex-wrap gap-x-2 font-mono text-caption">
            {details.parents.length === 0 && <span className="text-muted">None</span>}
            {details.parents.map((parent) =>
              listed(parent) ? (
                <button
                  key={parent}
                  type="button"
                  className="text-accent-text hover:underline"
                  onClick={() => onSelect(parent)}
                >
                  {parent.slice(0, 7)}
                </button>
              ) : (
                <span key={parent} className="select-text">
                  {parent.slice(0, 7)}
                </span>
              ),
            )}
          </dd>
          <dt className="text-muted">Author</dt>
          <dd className="select-text">
            {details.author} <span className="text-muted">&lt;{details.email}&gt;</span>
          </dd>
          <dt className="text-muted">Date</dt>
          <dd>{formatDate(details.date)}</dd>
          {!sameCommitter && (
            <>
              <dt className="text-muted">Committer</dt>
              <dd className="select-text">
                {details.committer}{' '}
                <span className="text-muted">&lt;{details.committerEmail}&gt;</span>
              </dd>
            </>
          )}
          {details.commitDate !== details.date && (
            <>
              <dt className="text-muted">Committed</dt>
              <dd>{formatDate(details.commitDate)}</dd>
            </>
          )}
        </dl>
        <p className="mt-3 whitespace-pre-wrap break-words select-text">{details.message}</p>
      </div>
      <div className="min-h-0 overflow-y-auto py-2 pr-2 scroll-stable">
        <p className="px-3 pb-1 text-caption font-medium text-muted">
          {details.files.length + details.more === 1
            ? '1 file changed'
            : `${(details.files.length + details.more).toLocaleString()} files changed`}
          {details.parents.length > 1 && ' (against the first parent)'}
        </p>
        <FileTree
          files={details.files}
          load={(path) => gui.graphDiff(details.hash, path)}
          view={view}
        />
        {details.more > 0 && (
          <p className="px-3 py-1 text-small text-muted">
            And {details.more.toLocaleString()} more.
          </p>
        )}
      </div>
    </div>
  )
}

const GROUPS: { group: ScmGroup; title: string }[] = [
  { group: 'conflicts', title: 'Merge Changes' },
  { group: 'staged', title: 'Staged Changes' },
  { group: 'changes', title: 'Changes' },
]

function Uncommitted({ repo, view }: { repo: Repo; view: FilesView }) {
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto py-2 pr-2 scroll-stable">
      {GROUPS.map(({ group, title }) => {
        const { files, more } = repo[group]
        if (!files.length) return null
        return (
          <div key={group} className="mb-2">
            <p className="px-3 pb-1 text-caption font-medium text-muted">
              {title} ({(files.length + more).toLocaleString()})
            </p>
            <FileTree
              files={files}
              load={(path) => gui.graphWorktreeDiff(path, group)}
              version={repo.busy}
              view={view}
            />
          </div>
        )
      })}
    </div>
  )
}

type LoadDiff = (path: string) => Promise<GraphDiff | ScmDiff | null>

/** Each level of the tree, in px, as the source control panel indents it */
const INDENT = 12
/** A folder's or file's row starts here: after the levels above it. */
const rowStart = (depth: number) => 12 + depth * INDENT

/** Changed files: in their folders, every folder open, or (`list`) one row each. */
export function FileTree<F extends ScmFile | GraphFile>({
  files,
  load,
  version,
  view = 'tree',
}: {
  files: F[]
  load: LoadDiff
  /** Read again when this changes (git finished something) */
  version?: unknown
  view?: FilesView
}) {
  const tree = useMemo(() => (view === 'tree' ? fileTree(files) : null), [view, files])
  return (
    <ul>
      {tree ? (
        <TreeNodes nodes={tree} depth={0} load={load} version={version} />
      ) : (
        files.map((file) => (
          <FileRow key={fileKey(file)} file={file} load={() => load(file.path)} version={version} />
        ))
      )}
    </ul>
  )
}

const fileKey = (file: ScmFile) => `${file.from ?? ''}\0${file.path}`

function TreeNodes({
  nodes,
  depth,
  load,
  version,
}: {
  nodes: ScmTreeNode<ScmFile | GraphFile>[]
  depth: number
  load: LoadDiff
  version: unknown
}) {
  return nodes.map((node) =>
    node.kind === 'folder' ? (
      <FolderRow key={node.path} folder={node} depth={depth} load={load} version={version} />
    ) : (
      <FileRow
        key={fileKey(node.file)}
        file={node.file}
        depth={depth}
        load={() => load(node.file.path)}
        version={version}
      />
    ),
  )
}

function FolderRow({
  folder,
  depth,
  load,
  version,
}: {
  folder: ScmFolder<ScmFile | GraphFile>
  depth: number
  load: LoadDiff
  version: unknown
}) {
  const [open, setOpen] = useState(true)
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <li className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        title={folder.path}
        className="flex h-6 items-center gap-1 pr-3 text-left outline-none hover:bg-hover focus-visible:bg-hover"
        style={{ paddingLeft: rowStart(depth) }}
        onClick={() => setOpen(!open)}
      >
        <Chevron className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
        <FolderIcon name={folder.name} open={open} />
        <span className="truncate">{folder.name}</span>
      </button>
      {open && (
        <ul>
          <TreeNodes nodes={folder.children} depth={depth + 1} load={load} version={version} />
        </ul>
      )}
    </li>
  )
}

/** A changed file, opening to its diff under it. */
function FileRow({
  file,
  depth,
  load,
  version,
}: {
  file: ScmFile | GraphFile
  /** Its level in the tree; the list has none, and shows its folder instead */
  depth?: number
  load: () => Promise<GraphDiff | ScmDiff | null>
  version: unknown
}) {
  const [open, setOpen] = useState(false)
  const slash = file.path.lastIndexOf('/')
  const name = file.path.slice(slash + 1)
  const dir = depth === undefined && slash >= 0 ? file.path.slice(0, slash) : ''
  const code = SCM_CODES[file.code]
  const counts = 'added' in file ? file : null
  return (
    <li className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        title={file.from ? `${file.from} → ${file.path}` : file.path}
        className="flex h-6 items-center gap-1.5 pr-3 text-left outline-none hover:bg-hover focus-visible:bg-hover"
        // A file lines up with its folder's name, past where a chevron would be.
        style={{ paddingLeft: depth === undefined ? 12 : rowStart(depth) + 18 }}
        onClick={() => setOpen(!open)}
      >
        <FileIcon name={name} />
        <span className={cn('truncate', file.code === 'D' && 'line-through')}>{name}</span>
        {dir && <span className="min-w-0 truncate text-small text-subtle">{dir}</span>}
        <span className="flex-1" />
        {counts && counts.added !== null && (
          <span className="shrink-0 font-mono text-caption tabular-nums">
            <span className="text-success">+{counts.added}</span>{' '}
            <span className="text-danger">−{counts.deleted}</span>
          </span>
        )}
        <span
          className={cn('w-3 shrink-0 text-center font-mono text-small font-semibold', code.tone)}
          title={code.word}
        >
          {code.letter}
        </span>
      </button>
      {open && <FileDiff load={load} version={version} />}
    </li>
  )
}

function FileDiff({
  load,
  version,
}: {
  load: () => Promise<GraphDiff | ScmDiff | null>
  version: unknown
}) {
  const [diff, setDiff] = useState<GraphDiff | null | 'loading'>('loading')
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once per file, and again when git finishes something.
  useEffect(() => {
    if (version) return
    let live = true
    void load().then((next) => {
      if (live) setDiff(next)
    })
    return () => {
      live = false
    }
  }, [version])
  if (diff === 'loading')
    return (
      <div className="px-6 py-1">
        <Spinner />
      </div>
    )
  return <DiffText diff={diff} className="mx-3 mb-1" />
}
