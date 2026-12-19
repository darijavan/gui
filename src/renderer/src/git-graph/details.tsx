import { useEffect, useState } from 'react'
import {
  type CommitDetails,
  type GraphCommit,
  type GraphDiff,
  type GraphFile,
  type GraphRef,
  WORKTREE,
} from '../../../shared/git-graph'
import {
  SCM_CODES,
  type ScmDiff,
  type ScmFile,
  type ScmGroup,
  type ScmState,
} from '../../../shared/source-control'
import { gui } from '../lib/api'
import { cn } from '../lib/cn'
import { X } from '../lib/icons'
import { trackDrag } from '../lib/pointer-drag'
import { IconButton, Spinner } from '../lib/ui'
import { DiffText } from '../source-control/diff-text'
import { FileIcon } from '../source-control/file-icon'
import type { OpenMenu } from './app'
import { formatDate } from './format'
import { RefLabel } from './ref-label'

type Repo = Extract<ScmState, { kind: 'repo' }>

/**
 * The chosen commit, under the graph: who made it and when, its whole message, and the files
 * it changed, each opening to its diff. For Uncommitted Changes, the files the source control
 * panel lists. Its top edge drags to resize it.
 */
export function Details({
  row,
  color,
  repo,
  refs,
  branch,
  height,
  onResize,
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
  height: number
  onResize: (height: number) => void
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
      className="relative flex shrink-0 flex-col border-t-hairline border-line bg-surface"
      style={{ height }}
    >
      <div
        aria-hidden="true"
        className="absolute inset-x-0 -top-1 z-sticky h-2 cursor-row-resize"
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.preventDefault()
          let at = height
          trackDrag(
            event,
            (_dx, dy) => {
              at -= dy
              onResize(at)
            },
            () => undefined,
          )
        }}
      />
      <IconButton
        size="sm"
        label="Close details"
        icon={X}
        className="absolute top-2 right-2 z-sticky"
        onClick={onClose}
      />
      {worktree ? (
        <Uncommitted repo={repo} />
      ) : (
        <Commit
          hash={row.hash}
          color={color}
          refs={refs}
          branch={branch}
          onSelect={onSelect}
          onMenu={onMenu}
          listed={listed}
        />
      )}
    </section>
  )
}

function Commit({
  hash,
  color,
  refs,
  branch,
  onSelect,
  onMenu,
  listed,
}: {
  hash: string
  color: number
  refs: GraphRef[]
  branch: string | null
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
      <p className="p-4 text-muted">
        This commit can’t be read. It may be gone from the repository.
      </p>
    )
  const sameCommitter =
    details.committer === details.author && details.committerEmail === details.email
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(280px,2fr)_3fr]">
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
      <div className="min-h-0 overflow-y-auto py-2 pr-10 scroll-stable">
        <p className="px-3 pb-1 text-caption font-medium text-muted">
          {details.files.length + details.more === 1
            ? '1 file changed'
            : `${(details.files.length + details.more).toLocaleString()} files changed`}
          {details.parents.length > 1 && ' (against the first parent)'}
        </p>
        <ul>
          {details.files.map((file) => (
            <FileRow
              key={file.path}
              file={file}
              load={() => gui.graphDiff(details.hash, file.path)}
            />
          ))}
        </ul>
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

function Uncommitted({ repo }: { repo: Repo }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto py-2 pr-10 scroll-stable">
      {GROUPS.map(({ group, title }) => {
        const { files, more } = repo[group]
        if (!files.length) return null
        return (
          <div key={group} className="mb-2">
            <p className="px-3 pb-1 text-caption font-medium text-muted">
              {title} ({(files.length + more).toLocaleString()})
            </p>
            <ul>
              {files.map((file) => (
                <FileRow
                  key={file.path}
                  file={file}
                  load={() => gui.graphWorktreeDiff(file.path, group)}
                  version={repo.busy}
                />
              ))}
            </ul>
          </div>
        )
      })}
    </div>
  )
}

/** A changed file, opening to its diff under it. */
function FileRow({
  file,
  load,
  version,
}: {
  file: ScmFile | GraphFile
  load: () => Promise<GraphDiff | ScmDiff | null>
  /** Read again when this changes (git finished something) */
  version?: unknown
}) {
  const [open, setOpen] = useState(false)
  const slash = file.path.lastIndexOf('/')
  const name = file.path.slice(slash + 1)
  const dir = slash >= 0 ? file.path.slice(0, slash) : ''
  const code = SCM_CODES[file.code]
  const counts = 'added' in file ? file : null
  return (
    <li className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        title={file.from ? `${file.from} → ${file.path}` : file.path}
        className="flex h-6 items-center gap-1.5 px-3 text-left outline-none hover:bg-hover focus-visible:bg-hover"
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
