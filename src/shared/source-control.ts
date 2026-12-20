import { MAX_SCM_FILES } from './bounded'
import type { IconThemeId } from './icon-theme'
import type { ChatForm, PanelCorner } from './types'

/**
 * Source control: what the panel shows of the project's git repository, and the parsing of
 * git's own output into it. Pure, so main and the tests share it; git itself runs in main
 * (main/source-control.ts).
 */

/** How a file differs, by git's letter in `git status`: one per side (index, work tree). */
export type ScmCode = 'M' | 'A' | 'D' | 'R' | 'C' | 'T' | 'U' | '?'

/** The group a file is listed in, as VS Code has them. */
export type ScmGroup = 'staged' | 'changes' | 'conflicts'

export interface ScmFile {
  /** From the top of the work tree, with `/` */
  path: string
  /** Where a renamed or copied file came from; null otherwise */
  from: string | null
  /** Its change in this group */
  code: ScmCode
}

/** A file list, with how many more there were past MAX_SCM_FILES. */
export interface ScmFiles {
  files: ScmFile[]
  more: number
}

/** What the panel is waiting on, while git runs for it. */
export type ScmBusy =
  | 'refresh'
  | 'stage'
  | 'unstage'
  | 'discard'
  | 'commit'
  | 'checkout'
  | 'branch'
  | 'fetch'
  | 'pull'
  | 'push'
  | 'sync'
  | 'merge'
  | 'rebase'
  | 'cherry-pick'
  | 'revert'
  | 'reset'
  | 'tag'
  | 'delete'
  | 'rename'
  | 'abort'
  | 'continue'

export type ScmState =
  | {
      /** The folder isn't trusted yet: git can run the project's own code (hooks, fsmonitor) */
      kind: 'untrusted'
    }
  | { kind: 'no-git' }
  | { kind: 'no-repo' }
  | { kind: 'loading' }
  | {
      kind: 'repo'
      /** The checked-out branch; null when HEAD is detached */
      branch: string | null
      /** HEAD's commit, short; null before the first commit */
      head: string | null
      /** The branch it tracks ("origin/main"); null with none */
      upstream: string | null
      ahead: number
      behind: number
      /** Whether the repo has a remote at all, so Publish Branch has somewhere to go */
      hasRemote: boolean
      staged: ScmFiles
      changes: ScmFiles
      conflicts: ScmFiles
      /** A merge, rebase, cherry-pick or revert under way ("a merge"); null with none */
      operation: string | null
      busy: ScmBusy | null
      /** What the last action said when it failed, in git's words; null after one that worked */
      error: ScmError | null
    }

export interface ScmError {
  /** Git's first line */
  message: string
  /** All of it, when there's more than the first line (a hook's output) */
  detail: string | null
}

export interface ScmBranch {
  /** As git names it: "main", or "origin/main" for a remote one */
  name: string
  remote: boolean
  current: boolean
}

/** A file's diff, as git prints it, for the panel to draw inline. */
export interface ScmDiff {
  path: string
  group: ScmGroup
  /** `git diff` output from its first `@@`; empty for a binary file */
  text: string
  binary: boolean
  /** Cut short at MAX_SCM_DIFF_BYTES */
  truncated: boolean
}

/** What a file row's actions act on: the files, and the group they're listed in. */
export interface ScmTarget {
  group: ScmGroup
  paths: string[]
}

/** What main tells the panel's page: the repo, and where the panel sits in the window. */
export interface ScmPanelState {
  scm: ScmState
  /** The project's name, for the panel's title */
  project: string | null
  side: 'left' | 'right'
  /** The window's sidebar; otherwise a panel floating over the canvas */
  docked: boolean
  /** Floating, the panel, or its bubble once the user has pressed in the page */
  form: ChatForm
  /** Floating, the corner it's anchored by, where the bubble sits */
  corner: PanelCorner
  /** Sharing the chat's sidebar, as tabs: the header shows them */
  grouped: boolean
  /** The window's traffic lights are in the panel's header (a Mac, docked on the left) */
  trafficLights: boolean
  /** The tab row shows beside the panel: its header is as tall */
  tabRow: boolean
  /** Files in their folders, or one list with each file's folder beside it */
  view: 'tree' | 'list'
  /** The icons beside files and folders */
  icons: IconThemeId
}

export function isScmGroup(value: unknown): value is ScmGroup {
  return value === 'staged' || value === 'changes' || value === 'conflicts'
}

/** A path as the page may send it: relative, with `/`, and never out of the work tree. */
export function isScmPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return false
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value) || value.includes('\\')) return false
  if (value.includes('\0')) return false
  return value.split('/').every((part) => part !== '..' && part !== '')
}

export function isScmTarget(value: unknown): value is ScmTarget {
  if (!value || typeof value !== 'object') return false
  const { group, paths } = value as Record<string, unknown>
  return (
    isScmGroup(group) &&
    Array.isArray(paths) &&
    paths.length > 0 &&
    paths.length <= MAX_SCM_FILES &&
    paths.every(isScmPath)
  )
}

/** The branch the page asks for: a local or remote branch's name as git lists it. */
export function isBranchName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 255 &&
    !value.startsWith('-') &&
    !/[\0\s~^:?*[\\]/.test(value) &&
    !value.includes('..')
  )
}

interface Parsed {
  branch: string | null
  head: string | null
  upstream: string | null
  ahead: number
  behind: number
  staged: ScmFile[]
  changes: ScmFile[]
  conflicts: ScmFile[]
}

const CODES = new Set(['M', 'A', 'D', 'R', 'C', 'T', 'U'])

/** One side of a `git status` XY, as the panel's letter; null where that side is unchanged. */
function side(letter: string): ScmCode | null {
  return CODES.has(letter) ? (letter as ScmCode) : null
}

/** The rest of `line` after its first `count` space-separated fields: a path, spaces and all. */
function after(line: string, count: number): string {
  let at = 0
  for (let i = 0; i < count; i++) {
    at = line.indexOf(' ', at)
    if (at < 0) return ''
    at++
  }
  return line.slice(at)
}

/**
 * `git status --porcelain=v2 --branch -z --untracked-files=all`, as the panel lists it: each
 * file in Staged Changes for its index side, in Changes for its work tree side (a file can be
 * in both), and in Merge Changes while it's in conflict.
 */
export function parseStatus(out: string): Parsed {
  const parsed: Parsed = {
    branch: null,
    head: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    staged: [],
    changes: [],
    conflicts: [],
  }
  const entries = out.split('\0')
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] ?? ''
    if (!entry) continue
    if (entry.startsWith('# ')) {
      const [key, ...rest] = entry.slice(2).split(' ')
      const value = rest.join(' ')
      if (key === 'branch.oid') parsed.head = value === '(initial)' ? null : value.slice(0, 7)
      else if (key === 'branch.head') parsed.branch = value === '(detached)' ? null : value
      else if (key === 'branch.upstream') parsed.upstream = value || null
      else if (key === 'branch.ab') {
        const ab = /^\+(\d+) -(\d+)$/.exec(value)
        if (ab) {
          parsed.ahead = Number(ab[1])
          parsed.behind = Number(ab[2])
        }
      }
      continue
    }
    const kind = entry[0]
    if (kind === '?') {
      parsed.changes.push({ path: entry.slice(2), from: null, code: '?' })
      continue
    }
    if (kind === 'u') {
      parsed.conflicts.push({ path: after(entry, 10), from: null, code: 'U' })
      continue
    }
    if (kind !== '1' && kind !== '2') continue
    const index = side(entry[2] ?? '.')
    const work = side(entry[3] ?? '.')
    // A rename's path comes after its score, and where it came from is the next entry.
    const path = kind === '1' ? after(entry, 8) : after(entry, 9)
    const from = kind === '2' ? (entries[++i] ?? null) : null
    if (index)
      parsed.staged.push({ path, from: index === 'R' || index === 'C' ? from : null, code: index })
    if (work) parsed.changes.push({ path, from: null, code: work })
  }
  return parsed
}

/** A group's files within MAX_SCM_FILES, by path, and how many more there were. */
export function boundedFiles(files: ScmFile[]): ScmFiles {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return { files: sorted.slice(0, MAX_SCM_FILES), more: Math.max(0, sorted.length - MAX_SCM_FILES) }
}

/**
 * `git for-each-ref --format=%(HEAD)%00%(refname)` over refs/heads and refs/remotes: local
 * branches first, then remote ones, without the remotes' HEAD pointers.
 */
export function parseBranches(out: string): ScmBranch[] {
  const local: ScmBranch[] = []
  const remote: ScmBranch[] = []
  for (const line of out.split('\n')) {
    const [head, ref] = line.split('\0')
    if (!ref) continue
    if (ref.startsWith('refs/heads/'))
      local.push({ name: ref.slice('refs/heads/'.length), remote: false, current: head === '*' })
    else if (ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD'))
      remote.push({ name: ref.slice('refs/remotes/'.length), remote: true, current: false })
  }
  return [...local, ...remote]
}

/** Git's words when it fails: its first line, and all of it when there's more (a hook's). */
export function scmError(out: string, fallback = 'Git stopped without saying why.'): ScmError {
  const lines = out.split('\n').filter((line) => line.trim())
  const message = (lines[0] ?? fallback).replace(/^(fatal|error): /, '')
  return { message, detail: lines.length > 1 ? out : null }
}

/** How each code reads in the panel: its letter, its word, and its color class. */
export const SCM_CODES: Record<ScmCode, { letter: string; word: string; tone: string }> = {
  M: { letter: 'M', word: 'Modified', tone: 'text-warning' },
  A: { letter: 'A', word: 'Added', tone: 'text-success' },
  D: { letter: 'D', word: 'Deleted', tone: 'text-danger' },
  R: { letter: 'R', word: 'Renamed', tone: 'text-accent-text' },
  C: { letter: 'C', word: 'Copied', tone: 'text-accent-text' },
  T: { letter: 'T', word: 'Type changed', tone: 'text-warning' },
  U: { letter: '!', word: 'Conflict', tone: 'text-danger' },
  '?': { letter: 'U', word: 'Untracked', tone: 'text-success' },
}

/** A folder of changed files, as the tree view draws it. */
export interface ScmFolder<F extends ScmFile = ScmFile> {
  kind: 'folder'
  /** As shown: one folder's name, or a chain of folders with one child each ("src/main") */
  name: string
  /** From the top of the work tree */
  path: string
  children: ScmTreeNode<F>[]
  /** Every file in it, however deep: what its actions act on */
  paths: string[]
}

export type ScmTreeNode<F extends ScmFile = ScmFile> = ScmFolder<F> | { kind: 'file'; file: F }

/**
 * A group's files in their folders, as VS Code's tree view has them: folders before files,
 * each by name, and a folder with only one folder in it drawn as one row with its child.
 */
export function fileTree<F extends ScmFile>(files: F[]): ScmTreeNode<F>[] {
  const root: ScmFolder<F> = { kind: 'folder', name: '', path: '', children: [], paths: [] }
  const folders = new Map<string, ScmFolder<F>>([['', root]])
  const folderAt = (path: string): ScmFolder<F> => {
    const known = folders.get(path)
    if (known) return known
    const slash = path.lastIndexOf('/')
    const parent = folderAt(slash < 0 ? '' : path.slice(0, slash))
    const folder: ScmFolder<F> = {
      kind: 'folder',
      name: path.slice(slash + 1),
      path,
      children: [],
      paths: [],
    }
    parent.children.push(folder)
    folders.set(path, folder)
    return folder
  }
  for (const file of files) {
    const slash = file.path.lastIndexOf('/')
    folderAt(slash < 0 ? '' : file.path.slice(0, slash)).children.push({ kind: 'file', file })
    // Each folder on the way acts on the file too.
    for (let at = file.path.lastIndexOf('/'); at >= 0; at = file.path.lastIndexOf('/', at - 1)) {
      folders.get(file.path.slice(0, at))?.paths.push(file.path)
      if (at === 0) break
    }
  }
  return arrange(root, true).children
}

const nodeName = (node: ScmTreeNode) => (node.kind === 'folder' ? node.name : node.file.path)

function arrange<F extends ScmFile>(folder: ScmFolder<F>, top = false): ScmFolder<F> {
  let node = folder
  // A chain of folders with one folder each is one row: "src/main". Not the top: it's no row.
  while (!top && node.children.length === 1 && node.children[0]?.kind === 'folder') {
    const only = node.children[0] as ScmFolder<F>
    node = { ...only, name: `${node.name}/${only.name}` }
  }
  const children = node.children
    .map((child) => (child.kind === 'folder' ? arrange(child) : child))
    .sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
      const x = nodeName(a).toLowerCase()
      const y = nodeName(b).toLowerCase()
      return x < y ? -1 : x > y ? 1 : 0
    })
  return { ...node, children }
}
