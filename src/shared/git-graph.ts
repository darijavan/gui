import { MAX_GRAPH_COMMITS, MAX_SCM_FILES } from './bounded'
import type { IconThemeId } from './icon-theme'
import type { ScmCode, ScmFile, ScmState } from './source-control'

/**
 * The Git Graph window: the project's history as a graph of commits with their branches and
 * tags, like VS Code's Git Graph extension shows it. Pure, so main and the tests share it; git
 * itself runs in main (main/source-control.ts) and the window in main/git-graph-window.ts.
 */

/** One commit, as the graph lists it. */
export interface GraphCommit {
  /** In full */
  hash: string
  /** In full; the first is the one it was made on, a merge's others what it merged */
  parents: string[]
  author: string
  email: string
  /** When it was authored, ms since the epoch */
  date: number
  /** The message's first line */
  subject: string
}

export type GraphRefKind = 'head' | 'remote' | 'tag'

/** A branch or tag, and the commit it points at. */
export interface GraphRef {
  /** As git names it in full: "refs/heads/main", "refs/remotes/origin/main", "refs/tags/v1" */
  ref: string
  /** As shown: "main", "origin/main", "v1" */
  name: string
  kind: GraphRefKind
  /** The commit; for an annotated tag, the commit it tags */
  hash: string
}

/** What the window asks to see. */
export interface GraphQuery {
  /** Full ref names to show the history of; null for every branch */
  refs: string[] | null
  /** With every branch, the remotes' branches too */
  remotes: boolean
  /** How many commits, at most */
  limit: number
}

export interface GraphLog {
  commits: GraphCommit[]
  /** Every branch and tag, whether or not its commit is listed */
  refs: GraphRef[]
  /** HEAD's commit, in full; null before the first commit */
  head: string | null
  /** The checked-out branch; null when HEAD is detached */
  branch: string | null
  /** There are commits past the last one listed */
  more: boolean
}

/** A file a commit changed: its change, and how many lines (null for a binary file). */
export interface GraphFile extends ScmFile {
  added: number | null
  deleted: number | null
}

/** Where a commit is: whether HEAD has it, and the branches that do (local and remote). */
export interface CommitContains {
  head: boolean
  /** Full ref names, as git sorts them */
  refs: string[]
}

export interface CommitDetails {
  hash: string
  parents: string[]
  author: string
  email: string
  date: number
  committer: string
  committerEmail: string
  commitDate: number
  /** The whole message */
  message: string
  /** Against its first parent (a merge's), or everything for the first commit */
  files: GraphFile[]
  /** Files past MAX_SCM_FILES */
  more: number
}

/** A file's diff in a commit, as git prints it from its first `@@`. */
export interface GraphDiff {
  text: string
  binary: boolean
  /** Cut short at MAX_SCM_DIFF_BYTES */
  truncated: boolean
}

/** What main tells the Git Graph window's page. */
export interface GraphWindowState {
  /** The project's name, for the title */
  project: string
  /** The repo as the source control panel sees it: the uncommitted changes come from here */
  scm: ScmState
  icons: IconThemeId
  /** Goes up when a branch, a tag or HEAD moves: time to read the log again */
  version: number
}

/** git log's format: fields apart by US, each commit ended by RS. */
export const LOG_FORMAT = '%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1e'
/** git show's for one commit's details: the whole message last, since it may hold anything. */
export const DETAILS_FORMAT = '%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ce%x1f%ct%x1f%B'
/** for-each-ref's: the object, what an annotated tag points at, and the full name. */
export const REFS_FORMAT = '%(objectname)%00%(*objectname)%00%(refname)'

const FIELD = '\x1f'
const RECORD = '\x1e'

/** A commit as git names it in full: SHA-1, or SHA-256 in a repo that uses it. */
export function isCommitHash(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)
}

/** A ref the page may ask for: a branch, remote branch or tag, in full. */
export function isRefName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 512 &&
    /^refs\/(?:heads|remotes|tags)\//.test(value) &&
    !/[\0\s~^:?*[\\]/.test(value) &&
    !value.includes('..')
  )
}

export function isGraphQuery(value: unknown): value is GraphQuery {
  if (!value || typeof value !== 'object') return false
  const { refs, remotes, limit } = value as Record<string, unknown>
  return (
    (refs === null || (Array.isArray(refs) && refs.length <= 1000 && refs.every(isRefName))) &&
    typeof remotes === 'boolean' &&
    typeof limit === 'number' &&
    Number.isInteger(limit) &&
    limit > 0 &&
    limit <= MAX_GRAPH_COMMITS
  )
}

const seconds = (text: string | undefined) => {
  const value = Number(text)
  return Number.isFinite(value) ? value * 1000 : 0
}

/** `git log --format=LOG_FORMAT`'s commits. */
export function parseLog(out: string): GraphCommit[] {
  const commits: GraphCommit[] = []
  for (const record of out.split(RECORD)) {
    const fields = record.replace(/^\n/, '').split(FIELD)
    const [hash, parents, author, email, date] = fields
    if (!hash || !isCommitHash(hash)) continue
    commits.push({
      hash,
      parents: parents ? parents.split(' ').filter(Boolean) : [],
      author: author ?? '',
      email: email ?? '',
      date: seconds(date),
      // A subject with a US in it keeps it.
      subject: fields.slice(5).join(FIELD),
    })
  }
  return commits
}

/**
 * `git for-each-ref --format=REFS_FORMAT` over refs/heads, refs/remotes and refs/tags:
 * branches, then the remotes', then tags, without the remotes' HEAD pointers.
 */
export function parseRefs(out: string): GraphRef[] {
  const order: Record<GraphRefKind, number> = { head: 0, remote: 1, tag: 2 }
  const refs: GraphRef[] = []
  for (const line of out.split('\n')) {
    const [object, peeled, ref] = line.split('\0')
    if (!object || !ref) continue
    const hash = peeled || object
    if (ref.startsWith('refs/heads/'))
      refs.push({ ref, name: ref.slice('refs/heads/'.length), kind: 'head', hash })
    else if (ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD'))
      refs.push({ ref, name: ref.slice('refs/remotes/'.length), kind: 'remote', hash })
    else if (ref.startsWith('refs/tags/'))
      refs.push({ ref, name: ref.slice('refs/tags/'.length), kind: 'tag', hash })
  }
  return refs.sort((a, b) => order[a.kind] - order[b.kind])
}

/** `git show -s --format=DETAILS_FORMAT`'s commit, its files still to come. */
export function parseDetails(out: string): Omit<CommitDetails, 'files' | 'more'> | null {
  const fields = out.split(FIELD)
  const [hash, parents, author, email, date, committer, committerEmail, commitDate] = fields
  if (!hash || !isCommitHash(hash)) return null
  return {
    hash,
    parents: parents ? parents.split(' ').filter(Boolean) : [],
    author: author ?? '',
    email: email ?? '',
    date: seconds(date),
    committer: committer ?? '',
    committerEmail: committerEmail ?? '',
    commitDate: seconds(commitDate),
    message: fields.slice(8).join(FIELD).trimEnd(),
  }
}

const CODES = new Set<string>(['M', 'A', 'D', 'R', 'C', 'T', 'U'])

/**
 * `git diff-tree --name-status -z` and `--numstat -z` together: each changed file, its change,
 * and how many lines it gained and lost.
 */
export function parseCommitFiles(nameStatus: string, numstat: string): GraphFile[] {
  const counts = new Map<string, { added: number | null; deleted: number | null }>()
  const stats = numstat.split('\0')
  for (let i = 0; i < stats.length; i++) {
    const entry = stats[i] ?? ''
    const match = /^(-|\d+)\t(-|\d+)\t(.*)$/.exec(entry)
    if (!match) continue
    // A rename's paths are the next two entries, from and to.
    let path = match[3] ?? ''
    if (!path) {
      i += 2
      path = stats[i] ?? ''
    }
    counts.set(path, {
      added: match[1] === '-' ? null : Number(match[1]),
      deleted: match[2] === '-' ? null : Number(match[2]),
    })
  }
  const files: GraphFile[] = []
  const entries = nameStatus.split('\0')
  for (let i = 0; i < entries.length; i++) {
    const status = entries[i] ?? ''
    if (!status) continue
    const letter = status[0] ?? ''
    if (!CODES.has(letter)) continue
    const renamed = letter === 'R' || letter === 'C'
    const from = renamed ? (entries[++i] ?? null) : null
    const path = entries[++i] ?? ''
    if (!path) continue
    const count = counts.get(path) ?? { added: null, deleted: null }
    files.push({ path, from, code: letter as ScmCode, ...count })
  }
  return files
}

/** A commit's files within MAX_SCM_FILES, by path, and how many more there were. */
export function boundedCommitFiles(files: GraphFile[]): { files: GraphFile[]; more: number } {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return { files: sorted.slice(0, MAX_SCM_FILES), more: Math.max(0, sorted.length - MAX_SCM_FILES) }
}

/** `git diff`'s output as the window draws it: from the first hunk, or nothing for a binary. */
export function diffBody(out: string, truncated: boolean): GraphDiff {
  const binary = /^Binary files .* differ$/m.test(out)
  const start = out.search(/^@@/m)
  return { text: binary || start < 0 ? '' : out.slice(start), binary, truncated }
}

/** A line through one row of the graph: from a lane at its top (or node) to one at its bottom. */
export interface GraphLine {
  from: number
  to: number
  /** Its lane's color, by index into the window's palette */
  color: number
}

export interface GraphRow {
  /** The lane the commit's dot is in */
  lane: number
  color: number
  /** Lines from the row's top edge to its middle: each lane that was running, to where it goes */
  up: GraphLine[]
  /** Lines from its middle to its bottom edge: from the dot to its parents, and lanes passing by */
  down: GraphLine[]
  /** Lanes this row touches: its width in lanes */
  lanes: number
}

export interface GraphLayout {
  rows: GraphRow[]
  /** The most lanes any row has */
  lanes: number
}

/**
 * Lays commits out in lanes, as Git Graph draws them: each commit in the lane that was waiting
 * for it (a branch's tip in the first free one), its first parent carried on in that lane, and
 * each other parent of a merge joined to the lane already waiting for it or a new one. Lanes
 * that wait for the same commit run side by side and meet at it. Commits must come children
 * first, as `git log` lists them.
 */
export function layoutGraph(commits: readonly { hash: string; parents: string[] }[]): GraphLayout {
  /** The commit each lane waits for next; null where a lane is free */
  const lanes: (string | null)[] = []
  const colors: number[] = []
  let nextColor = 0
  let widest = 0
  const free = () => {
    const at = lanes.indexOf(null)
    return at < 0 ? lanes.length : at
  }
  const rows = commits.map((commit): GraphRow => {
    const before = lanes.slice()
    const beforeColors = colors.slice()
    const incoming: number[] = []
    before.forEach((wanted, at) => {
      if (wanted === commit.hash) incoming.push(at)
    })
    const lane = incoming[0] ?? free()
    const color = incoming.length ? (beforeColors[lane] ?? 0) : nextColor++
    const up: GraphLine[] = []
    before.forEach((wanted, at) => {
      if (wanted === null) return
      up.push({ from: at, to: wanted === commit.hash ? lane : at, color: beforeColors[at] ?? 0 })
    })
    for (const at of incoming) lanes[at] = null

    const down: GraphLine[] = []
    const [first, ...merged] = commit.parents
    if (first) {
      lanes[lane] = first
      colors[lane] = color
    } else lanes[lane] = null
    const own = new Set<number>([lane])
    for (const parent of merged) {
      let at = lanes.indexOf(parent)
      if (at < 0) {
        at = free()
        lanes[at] = parent
        colors[at] = nextColor++
        own.add(at)
      }
      down.push({ from: lane, to: at, color: colors[at] ?? 0 })
    }
    if (first) down.unshift({ from: lane, to: lane, color })
    lanes.forEach((wanted, at) => {
      if (wanted !== null && !own.has(at)) down.push({ from: at, to: at, color: colors[at] ?? 0 })
    })
    while (lanes.length && lanes.at(-1) === null) {
      lanes.pop()
      colors.length = lanes.length
    }
    let width = lane + 1
    for (const line of [...up, ...down]) width = Math.max(width, line.from + 1, line.to + 1)
    widest = Math.max(widest, width)
    return { lane, color, up, down, lanes: width }
  })
  return { rows, lanes: widest }
}

/** The commit the Uncommitted Changes row stands for, above HEAD. */
export const WORKTREE = 'worktree'

/** Whether a commit or ref matches what the find field holds, as Git Graph's Find does. */
export function matchesFind(commit: GraphCommit, refs: readonly GraphRef[], find: string): boolean {
  const needle = find.trim().toLowerCase()
  if (!needle) return false
  return (
    commit.subject.toLowerCase().includes(needle) ||
    commit.author.toLowerCase().includes(needle) ||
    commit.email.toLowerCase().includes(needle) ||
    commit.hash.startsWith(needle) ||
    refs.some((ref) => ref.name.toLowerCase().includes(needle))
  )
}

/** What was right-clicked in the graph: a commit's row, or a branch or tag on it. */
export type GraphMenuTarget = { kind: 'commit'; hash: string } | { kind: 'ref'; ref: string }

/** What the page asks for after its menu: a name, which only it can take in. */
export type GraphPrompt =
  | { kind: 'branch'; hash: string }
  | { kind: 'tag'; hash: string }
  | { kind: 'rename'; ref: string; name: string }

export function isGraphMenuTarget(value: unknown): value is GraphMenuTarget {
  if (!value || typeof value !== 'object') return false
  const target = value as Record<string, unknown>
  return target.kind === 'commit'
    ? isCommitHash(target.hash)
    : target.kind === 'ref' && isRefName(target.ref)
}
