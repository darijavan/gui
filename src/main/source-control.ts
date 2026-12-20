import { EventEmitter } from 'node:events'
import { open, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { MAX_COMMIT_MESSAGE, MAX_SCM_DIFF_BYTES } from '../shared/bounded'
import {
  boundedCommitFiles,
  type CommitContains,
  type CommitDetails,
  DETAILS_FORMAT,
  diffBody,
  type GraphDiff,
  type GraphLog,
  type GraphQuery,
  type GraphRef,
  LOG_FORMAT,
  parseCommitFiles,
  parseDetails,
  parseLog,
  parseRefs,
  REFS_FORMAT,
} from '../shared/git-graph'
import { IS_WINDOWS } from '../shared/platform'
import {
  boundedFiles,
  parseBranches,
  parseStatus,
  type ScmBranch,
  type ScmBusy,
  type ScmDiff,
  type ScmError,
  type ScmFile,
  type ScmGroup,
  type ScmState,
  type ScmTarget,
  scmError,
} from '../shared/source-control'
import { findGit } from './executables'
import { endInput, execFile } from './process'
import { isTrusted } from './trust'

/**
 * The source control panel's git: the project's own repository, as the user's own git would
 * see it (their config, hooks and credentials), the way VS Code's Source Control uses it.
 * Status, diffs, staging, discarding, committing, branches, and syncing with the remote.
 *
 * Git runs only in a folder the user trusts: it can run the project's own code (hooks), and
 * this is a project the user may only just have opened. Nothing runs before then (branch.ts
 * reads the toolbar's branch from files for the same reason). Pathspecs are literal, fsmonitor
 * never runs, and nothing prompts on a terminal there isn't. Only files the panel lists can be
 * acted on, and discarding asks first (`confirm`).
 */

/** Pathspecs are literal (a file called `*` is that file), and fsmonitor doesn't run. */
const BASE = ['--literal-pathspecs', '-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false']
/** Local work: status, diff, add. */
const LOCAL_TIMEOUT_MS = 60_000
/** Talking to a remote, which may wait on the user's credential helper. */
const REMOTE_TIMEOUT_MS = 180_000
/** Paths per command, well under any system's command-line limit. */
const PATH_BATCH = 100

/** Why a commit can't simply happen, when a merge, rebase, cherry-pick or revert is under way. */
const IN_PROGRESS: [string, Operation, string][] = [
  ['MERGE_HEAD', 'merge', 'a merge'],
  ['rebase-merge', 'rebase', 'a rebase'],
  ['rebase-apply', 'rebase', 'a rebase'],
  ['CHERRY_PICK_HEAD', 'cherry-pick', 'a cherry-pick'],
  ['REVERT_HEAD', 'revert', 'a revert'],
]

/** What can be under way, as git's own command for it (`git <it> --abort`). */
type Operation = 'merge' | 'rebase' | 'cherry-pick' | 'revert'

/** How far `reset` takes the work: the index and files kept, files kept, or nothing kept. */
export type ResetMode = 'soft' | 'mixed' | 'hard'

interface GitResult {
  code: number
  /** stdout and stderr, trimmed, for git's words */
  out: string
  stdout: string
  /** stdout went past `maxBuffer` and was cut short */
  truncated: boolean
}

interface GitOptions {
  timeout?: number
  maxBuffer?: number
  /** Written to git's stdin */
  input?: string
}

/** A failure the panel shows in git's words. */
class ScmFailure extends Error {
  constructor(readonly error: ScmError) {
    super(error.message)
  }
}

export interface SourceControlDeps {
  env: () => Promise<NodeJS.ProcessEnv>
  /** Asks the user (a native sheet on the window); true to go ahead */
  confirm: (options: { message: string; detail: string; button: string }) => Promise<boolean>
}

const chunk = <T>(items: T[]) =>
  Array.from({ length: Math.ceil(items.length / PATH_BATCH) }, (_, i) =>
    items.slice(i * PATH_BATCH, (i + 1) * PATH_BATCH),
  )

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`

export class SourceControl extends EventEmitter<{ change: [state: ScmState]; dispose: [] }> {
  private current: ScmState = { kind: 'loading' }
  /** The work tree's top folder and its git folder, once found */
  private repo: { top: string; gitDir: string } | null = null
  private files: { staged: ScmFile[]; changes: ScmFile[]; conflicts: ScmFile[] } = {
    staged: [],
    changes: [],
    conflicts: [],
  }
  private busy: ScmBusy | null = null
  private error: ScmError | null = null
  /** One action at a time, in the order asked */
  private queue: Promise<unknown> = Promise.resolve()
  private refreshing: Promise<void> | null = null
  private again = false
  private disposed = false

  constructor(
    private readonly root: string,
    private readonly deps: SourceControlDeps,
  ) {
    super()
  }

  get state(): ScmState {
    return this.current
  }

  get isDisposed() {
    return this.disposed
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.emit('dispose')
    this.removeAllListeners()
  }

  private set(state: ScmState) {
    if (this.disposed) return
    this.current = state
    this.emit('change', state)
  }

  /** The repo state again, with what's under way and the last failure as they are now. */
  private touch() {
    if (this.current.kind === 'repo')
      this.set({ ...this.current, busy: this.busy, error: this.error })
  }

  private async git(cwd: string, args: string[], options: GitOptions = {}): Promise<GitResult> {
    const env: NodeJS.ProcessEnv = {
      ...(await this.deps.env()),
      GIT_TERMINAL_PROMPT: '0',
      // Status doesn't take the index's lock, so the user's own git never finds it held.
      GIT_OPTIONAL_LOCKS: '0',
    }
    for (const key of Object.keys(env)) {
      const name = IS_WINDOWS ? key.toUpperCase() : key
      if (['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR'].includes(name))
        delete env[key]
    }
    const git = await findGit(env)
    if (!git) return { code: 127, out: 'git was not found on PATH', stdout: '', truncated: false }
    return new Promise((done) => {
      const child = execFile(
        git,
        [...BASE, ...args],
        {
          cwd,
          env,
          encoding: 'utf8',
          maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024,
          timeout: options.timeout ?? LOCAL_TIMEOUT_MS,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          const truncated =
            (error as NodeJS.ErrnoException | null)?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
          const code = truncated ? 0 : error ? (typeof error.code === 'number' ? error.code : 1) : 0
          const out = [stdout, stderr].map((text) => String(text).trim()).filter(Boolean)
          done({ code, out: out.join('\n'), stdout: String(stdout), truncated })
        },
      )
      endInput(child, options.input ?? '')
    })
  }

  /** Git in the repo's top folder, failing in git's words. */
  private async must(args: string[], options?: GitOptions): Promise<GitResult> {
    const repo = this.repo
    if (!repo)
      throw new ScmFailure({ message: 'This folder isn’t a git repository.', detail: null })
    const result = await this.git(repo.top, args, options)
    if (result.code !== 0) throw new ScmFailure(scmError(result.out))
    return result
  }

  /** Reads the repo again; calls that come while one runs share the next one. */
  refresh(): Promise<void> {
    if (this.refreshing) {
      this.again = true
      return this.refreshing
    }
    this.refreshing = (async () => {
      try {
        do {
          this.again = false
          await this.read()
        } while (this.again && !this.disposed)
      } finally {
        this.refreshing = null
      }
    })()
    return this.refreshing
  }

  private async read() {
    if (this.disposed) return
    if (!(await isTrusted(this.root).catch(() => false))) {
      this.repo = null
      return this.set({ kind: 'untrusted' })
    }
    if (!this.repo) {
      const found = await this.git(this.root, [
        'rev-parse',
        '--show-toplevel',
        '--absolute-git-dir',
      ])
      if (found.code === 127) return this.set({ kind: 'no-git' })
      const [top, gitDir] = found.stdout.trim().split('\n')
      if (found.code !== 0 || !top || !gitDir) return this.set({ kind: 'no-repo' })
      this.repo = { top, gitDir }
    }
    const repo = this.repo
    const [status, remotes, operation] = await Promise.all([
      this.git(repo.top, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']),
      this.git(repo.top, ['remote']),
      this.operation(repo.gitDir),
    ])
    if (this.disposed) return
    if (status.code !== 0) {
      // The repo went (its .git removed): look for one again next time.
      this.repo = null
      return this.set({ kind: 'no-repo' })
    }
    const parsed = parseStatus(status.stdout)
    this.files = { staged: parsed.staged, changes: parsed.changes, conflicts: parsed.conflicts }
    this.set({
      kind: 'repo',
      branch: parsed.branch,
      head: parsed.head,
      upstream: parsed.upstream,
      ahead: parsed.ahead,
      behind: parsed.behind,
      hasRemote: remotes.code === 0 && remotes.stdout.trim().length > 0,
      staged: boundedFiles(parsed.staged),
      changes: boundedFiles(parsed.changes),
      conflicts: boundedFiles(parsed.conflicts),
      operation,
      busy: this.busy,
      error: this.error,
    })
  }

  private async operation(gitDir: string): Promise<string | null> {
    return (await this.operationUnderWay(gitDir))?.words ?? null
  }

  private async operationUnderWay(gitDir: string) {
    for (const [file, kind, words] of IN_PROGRESS)
      if (await stat(join(gitDir, file)).catch(() => null)) return { kind, words }
    return null
  }

  /**
   * One action, after any before it: the panel shows it under way, then what it said if it
   * failed, and the repo is read again either way.
   */
  private run<T>(busy: ScmBusy, action: () => Promise<T>): Promise<T | null> {
    const next = this.queue.then(async () => {
      if (this.disposed) return null
      this.busy = busy
      this.error = null
      this.touch()
      try {
        return await action()
      } catch (error) {
        this.error =
          error instanceof ScmFailure
            ? error.error
            : { message: error instanceof Error ? error.message : String(error), detail: null }
        return null
      } finally {
        this.busy = null
        await this.refresh()
        this.touch()
      }
    })
    this.queue = next.catch(() => undefined)
    return next
  }

  /** The files of `target` the panel lists in its group now; anything else is left alone. */
  private listed(target: ScmTarget): ScmFile[] {
    const files = this.files[target.group]
    const wanted = new Set(target.paths)
    return files.filter((file) => wanted.has(file.path))
  }

  /** Clears what the last failure said, as the panel's × does. */
  dismissError() {
    this.error = null
    this.touch()
  }

  /** Stages `target` (Changes or Merge Changes): new, changed and deleted files alike. */
  stage(target: ScmTarget) {
    return this.run('stage', async () => {
      if (target.group === 'staged') return
      const paths = this.listed(target).map((file) => file.path)
      for (const batch of chunk(paths)) await this.must(['add', '-A', '--', ...batch])
    })
  }

  /** Takes `target` out of Staged Changes, its changes kept in the work tree. */
  unstage(target: ScmTarget) {
    return this.run('unstage', async () => {
      if (target.group !== 'staged') return
      const files = this.listed(target)
      // A rename is unstaged on both its paths.
      const paths = [
        ...new Set(files.flatMap((file) => (file.from ? [file.path, file.from] : [file.path]))),
      ]
      const head = this.current.kind === 'repo' ? this.current.head : null
      for (const batch of chunk(paths)) {
        // Before the first commit there's no HEAD to restore from: the index entries go.
        if (head) await this.must(['restore', '--staged', '--', ...batch])
        else await this.must(['rm', '--cached', '-r', '-q', '--', ...batch])
      }
    })
  }

  /**
   * Throws away `target`'s changes in the work tree (Changes only): changed files go back to
   * what's staged or committed, new files are deleted. Asks first; it can't be undone.
   */
  discard(target: ScmTarget) {
    return this.run('discard', async () => {
      if (target.group !== 'changes') return
      const files = this.listed(target)
      if (!files.length) return
      const untracked = files.filter((file) => file.code === '?').map((file) => file.path)
      const tracked = files.filter((file) => file.code !== '?').map((file) => file.path)
      const one = files.length === 1 ? files[0]?.path : null
      const ok = await this.deps.confirm({
        message: one
          ? `Discard your changes to ${one}?`
          : `Discard your changes to ${plural(files.length, 'file')}?`,
        detail: untracked.length
          ? `${plural(untracked.length, 'new file is', 'new files are')} deleted. This can’t be undone.`
          : 'This can’t be undone.',
        button: untracked.length && !tracked.length ? 'Delete' : 'Discard',
      })
      if (!ok) return
      for (const batch of chunk(tracked)) await this.must(['restore', '--worktree', '--', ...batch])
      for (const batch of chunk(untracked)) await this.must(['clean', '-f', '-q', '--', ...batch])
    })
  }

  /**
   * Commits what's staged with `message`, its hooks running as for the user's own commits. With
   * nothing staged it offers to stage everything first, as VS Code does.
   */
  commit(message: string) {
    return this.run('commit', async () => {
      const text = message.trim()
      if (!text) throw new ScmFailure({ message: 'Write a commit message first.', detail: null })
      if (text.length > MAX_COMMIT_MESSAGE)
        throw new ScmFailure({ message: 'That commit message is too long.', detail: null })
      if (!this.files.staged.length) {
        if (!this.files.changes.length)
          throw new ScmFailure({ message: 'There’s nothing to commit.', detail: null })
        const ok = await this.deps.confirm({
          message: 'There are no staged changes. Stage all your changes and commit them?',
          detail: `${plural(this.files.changes.length, 'file')} will be committed.`,
          button: 'Stage All and Commit',
        })
        if (!ok) return false
        await this.must(['add', '-A'])
      }
      // The message on stdin: a long one passed as an argument could pass Windows' limit.
      await this.must(['commit', '--quiet', '-F', '-'], { input: `${text}\n` })
      return true
    })
  }

  /** Local branches, then remote ones. */
  async branches(): Promise<ScmBranch[]> {
    if (!this.repo) return []
    const result = await this.git(this.repo.top, [
      'for-each-ref',
      '--format=%(HEAD)%00%(refname)',
      'refs/heads',
      'refs/remotes',
    ])
    return result.code === 0 ? parseBranches(result.stdout) : []
  }

  /**
   * Switches to `name`, a branch `branches` lists: a remote one is checked out as a local
   * branch tracking it (or the local one of its name, if there is one).
   */
  checkout(name: string) {
    return this.run('checkout', async () => {
      const branches = await this.branches()
      const branch = branches.find((each) => each.name === name)
      if (!branch)
        throw new ScmFailure({ message: `There’s no branch called ${name}.`, detail: null })
      if (!branch.remote) return void (await this.must(['switch', name]))
      const local = name.slice(name.indexOf('/') + 1)
      if (branches.some((each) => !each.remote && each.name === local))
        return void (await this.must(['switch', local]))
      await this.must(['switch', '--track', name])
    })
  }

  /** A new branch from where HEAD is, switched to. */
  createBranch(name: string) {
    return this.run('branch', async () => {
      await this.must(['check-ref-format', '--branch', name])
      await this.must(['switch', '-c', name])
    })
  }

  fetch() {
    return this.run('fetch', async () => {
      await this.must(['fetch', '--prune'], { timeout: REMOTE_TIMEOUT_MS })
    })
  }

  /** Pulls the tracked branch; a merge it needs is made without asking for its message. */
  pull() {
    return this.run('pull', async () => {
      await this.must(['pull', '--no-edit'], { timeout: REMOTE_TIMEOUT_MS })
    })
  }

  /** Pushes the branch; one that tracks nothing yet is published to the remote, tracking it. */
  push() {
    return this.run('push', () => this.pushBranch())
  }

  /** Pulls, then pushes, as VS Code's Sync Changes does. */
  sync() {
    return this.run('sync', async () => {
      const state = this.current
      if (state.kind === 'repo' && state.upstream)
        await this.must(['pull', '--no-edit'], { timeout: REMOTE_TIMEOUT_MS })
      await this.pushBranch()
    })
  }

  private async pushBranch() {
    const state = this.current
    if (state.kind !== 'repo') return
    if (state.upstream) return void (await this.must(['push'], { timeout: REMOTE_TIMEOUT_MS }))
    if (!state.branch)
      throw new ScmFailure({ message: 'Check out a branch before you push.', detail: null })
    const remotes = (await this.must(['remote'])).stdout.split('\n').filter(Boolean)
    const remote = remotes.includes('origin') ? 'origin' : remotes[0]
    if (!remote)
      throw new ScmFailure({ message: 'This repository has no remote to push to.', detail: null })
    await this.must(['push', '-u', remote, state.branch], { timeout: REMOTE_TIMEOUT_MS })
  }

  /**
   * The repo for the Git Graph window's reads: found (and trusted) by the last refresh, or by
   * one now. Null when it isn't a repo, isn't trusted, or this opening is over.
   */
  private async graphRepo(): Promise<{ top: string; gitDir: string } | null> {
    if (this.disposed) return null
    if (!this.repo || this.current.kind !== 'repo') await this.refresh()
    if (this.disposed || this.current.kind !== 'repo') return null
    return this.repo
  }

  /** Every branch, remote branch and tag. */
  async graphRefs(): Promise<GraphRef[]> {
    const repo = await this.graphRepo()
    if (!repo) return []
    const result = await this.git(repo.top, [
      'for-each-ref',
      `--format=${REFS_FORMAT}`,
      'refs/heads',
      'refs/remotes',
      'refs/tags',
    ])
    return result.code === 0 ? parseRefs(result.stdout) : []
  }

  /**
   * What changes when a branch, tag or HEAD moves: the Git Graph window reads the log again
   * when it does. Null when there's no repo to read.
   */
  async graphVersion(): Promise<string | null> {
    const repo = await this.graphRepo()
    if (!repo) return null
    const [refs, head] = await Promise.all([
      this.git(repo.top, ['for-each-ref', '--format=%(objectname) %(refname)']),
      this.git(repo.top, ['rev-parse', '-q', '--verify', 'HEAD']),
    ])
    return `${head.stdout.trim()}\n${refs.stdout}`
  }

  /** HEAD's commit in full; null before the first commit or with no repo. */
  async headCommit(): Promise<string | null> {
    const repo = await this.graphRepo()
    if (!repo) return null
    const head = await this.git(repo.top, ['rev-parse', '-q', '--verify', 'HEAD'])
    return head.code === 0 ? head.stdout.trim() || null : null
  }

  /**
   * The history the Git Graph window shows: newest first, children before their parents, of
   * the refs asked for (only ones the repo has), or of every branch, tag and HEAD.
   */
  async log(query: GraphQuery): Promise<GraphLog | null> {
    const repo = await this.graphRepo()
    if (!repo) return null
    const [refs, head, branch] = await Promise.all([
      this.graphRefs(),
      this.git(repo.top, ['rev-parse', '-q', '--verify', 'HEAD']),
      this.git(repo.top, ['symbolic-ref', '--short', '-q', 'HEAD']),
    ])
    const headHash = head.code === 0 ? head.stdout.trim() || null : null
    const known = new Set(refs.map((ref) => ref.ref))
    const asked = query.refs?.filter((ref) => known.has(ref)) ?? []
    // Every ref given is one git listed, so none can read as an option.
    const revs = asked.length
      ? asked
      : [
          '--branches',
          '--tags',
          ...(query.remotes ? ['--remotes'] : []),
          ...(headHash ? ['HEAD'] : []),
        ]
    if (!headHash && !refs.length)
      return { commits: [], refs, head: null, branch: branch.stdout.trim() || null, more: false }
    const result = await this.git(repo.top, [
      'log',
      '--date-order',
      '--no-color',
      `--format=${LOG_FORMAT}`,
      `--max-count=${query.limit + 1}`,
      ...revs,
      '--',
    ])
    if (result.code !== 0) throw new Error(scmError(result.out).message)
    const commits = parseLog(result.stdout)
    return {
      commits: commits.slice(0, query.limit),
      refs,
      head: headHash,
      branch: branch.code === 0 ? branch.stdout.trim() || null : null,
      more: commits.length > query.limit,
    }
  }

  /** A commit's message, who made it and when, and the files it changed against its first parent. */
  async commitDetails(hash: string): Promise<CommitDetails | null> {
    const repo = await this.graphRepo()
    if (!repo) return null
    const shown = await this.git(repo.top, [
      'show',
      '-s',
      '--no-color',
      `--format=${DETAILS_FORMAT}`,
      hash,
      '--',
    ])
    const details = shown.code === 0 ? parseDetails(shown.stdout) : null
    if (!details) return null
    const files = await this.commitFiles(repo.top, hash, details.parents[0] ?? null)
    return { ...details, ...boundedCommitFiles(files) }
  }

  /** Whether HEAD has the commit, and which branches do. */
  async commitContains(hash: string): Promise<CommitContains | null> {
    const repo = await this.graphRepo()
    if (!repo) return null
    const [head, refs] = await Promise.all([
      this.git(repo.top, ['merge-base', '--is-ancestor', hash, 'HEAD']),
      this.git(repo.top, [
        'for-each-ref',
        '--format=%(refname)',
        `--contains=${hash}`,
        'refs/heads',
        'refs/remotes',
      ]),
    ])
    if (refs.code !== 0) return null
    return { head: head.code === 0, refs: refs.stdout.split('\n').filter(Boolean) }
  }

  private async commitFiles(top: string, hash: string, parent: string | null) {
    const trees = parent ? [parent, hash] : ['--root', hash]
    const base = ['diff-tree', '--no-commit-id', '-r', '-M', '-z']
    const [names, counts] = await Promise.all([
      this.git(top, [...base, '--name-status', ...trees, '--']),
      this.git(top, [...base, '--numstat', ...trees, '--']),
    ])
    return names.code === 0 ? parseCommitFiles(names.stdout, counts.stdout) : []
  }

  /**
   * One file's diff in a commit, against its first parent; only a file the commit changed.
   * Cut short at MAX_SCM_DIFF_BYTES.
   */
  async commitDiff(hash: string, path: string): Promise<GraphDiff | null> {
    const repo = await this.graphRepo()
    if (!repo) return null
    const parents = await this.git(repo.top, ['rev-list', '--parents', '-n', '1', hash, '--'])
    if (parents.code !== 0) return null
    const parent = parents.stdout.trim().split(' ')[1] ?? null
    const file = (await this.commitFiles(repo.top, hash, parent)).find((each) => each.path === path)
    if (!file) return null
    const paths = file.from ? [file.from, file.path] : [file.path]
    const flags = ['--no-color', '--no-ext-diff', '--no-textconv', '-M']
    // The first commit has no parent to compare with: show prints it whole.
    const args = parent
      ? ['diff', ...flags, parent, hash, '--', ...paths]
      : ['show', ...flags, '--format=', hash, '--', ...paths]
    const result = await this.git(repo.top, args, { maxBuffer: MAX_SCM_DIFF_BYTES })
    return diffBody(result.stdout, result.truncated)
  }

  /**
   * The Git Graph's actions, each changing the repo as the user's own git would (their hooks
   * and config). Every commit is a full hash and every ref one the repo lists; the window has
   * asked the user first where one can lose work. Each runs after any before it, and the
   * panel and the graph show what it said if it failed.
   */

  /** The repo found, for an action that may come before the first refresh has. */
  private async ready() {
    if (!(await this.graphRepo()))
      throw new ScmFailure({ message: 'This folder isn’t a git repository.', detail: null })
  }

  /** A ref the repo has, by its full name; anything else fails in plain words. */
  private async knownRef(ref: string, kind?: GraphRef['kind']): Promise<GraphRef> {
    const found = (await this.graphRefs()).find(
      (each) => each.ref === ref && (!kind || each.kind === kind),
    )
    if (!found) throw new ScmFailure({ message: `There’s no ${ref} any more.`, detail: null })
    return found
  }

  /** A commit the repo has. */
  private async knownCommit(hash: string) {
    await this.ready()
    await this.must(['rev-parse', '-q', '--verify', `${hash}^{commit}`]).catch(() => {
      throw new ScmFailure({ message: 'That commit isn’t in the repository.', detail: null })
    })
  }

  /** How many parents a commit has: a merge's cherry-pick and revert follow its first. */
  private async parentCount(hash: string) {
    const out = (await this.must(['rev-list', '--parents', '-n', '1', hash, '--'])).stdout
    return out.trim().split(' ').length - 1
  }

  /** HEAD is detached at the commit. */
  checkoutCommit(hash: string) {
    return this.run('checkout', async () => {
      await this.knownCommit(hash)
      await this.must(['switch', '--detach', hash])
    })
  }

  /** A new branch at the commit, switched to if `checkout`. */
  branchAt(name: string, hash: string, checkout: boolean) {
    return this.run('branch', async () => {
      await this.knownCommit(hash)
      await this.must(['check-ref-format', '--branch', name])
      if (checkout) await this.must(['switch', '-c', name, hash])
      else await this.must(['branch', name, hash])
    })
  }

  /** A tag at the commit: annotated with `message`, or a lightweight one without. */
  tag(name: string, hash: string, message: string | null) {
    return this.run('tag', async () => {
      await this.knownCommit(hash)
      await this.must(['check-ref-format', `refs/tags/${name}`])
      const text = message?.trim()
      if (text) await this.must(['tag', '-a', '-F', '-', name, hash], { input: `${text}\n` })
      else await this.must(['tag', name, hash])
    })
  }

  /** Merges a branch, tag or commit into HEAD; `noFastForward` makes a merge commit always. */
  merge(target: string, noFastForward: boolean) {
    return this.run('merge', async () => {
      const rev = await this.revision(target)
      await this.must(['merge', '--no-edit', ...(noFastForward ? ['--no-ff'] : []), rev])
    })
  }

  /** HEAD's commits, made again on top of a branch, tag or commit. */
  rebase(target: string) {
    return this.run('rebase', async () => {
      const rev = await this.revision(target)
      await this.must(['rebase', rev])
    })
  }

  /** The commit's change, made again on HEAD (a merge's, against its first parent). */
  cherryPick(hash: string) {
    return this.run('cherry-pick', async () => {
      await this.knownCommit(hash)
      const mainline = (await this.parentCount(hash)) > 1 ? ['-m', '1'] : []
      await this.must(['cherry-pick', ...mainline, hash])
    })
  }

  /** A new commit undoing the commit's change (a merge's, against its first parent). */
  revert(hash: string) {
    return this.run('revert', async () => {
      await this.knownCommit(hash)
      const mainline = (await this.parentCount(hash)) > 1 ? ['-m', '1'] : []
      await this.must(['revert', '--no-edit', ...mainline, hash])
    })
  }

  /** HEAD (its branch) moves to the commit; `mode` says what becomes of the work. */
  reset(hash: string, mode: ResetMode) {
    return this.run('reset', async () => {
      await this.knownCommit(hash)
      await this.must(['reset', `--${mode}`, hash, '--'])
    })
  }

  /** A local branch goes; `force` even with commits nothing else has. */
  deleteBranch(ref: string, force: boolean) {
    return this.run('delete', async () => {
      const branch = await this.knownRef(ref, 'head')
      await this.must(['branch', force ? '-D' : '-d', branch.name])
    })
  }

  /** A branch on its remote goes: pushed as a deletion. */
  deleteRemoteBranch(ref: string) {
    return this.run('delete', async () => {
      const branch = await this.knownRef(ref, 'remote')
      const { remote, name } = await this.remoteOf(branch.name)
      await this.must(['push', remote, '--delete', name], { timeout: REMOTE_TIMEOUT_MS })
    })
  }

  renameBranch(ref: string, name: string) {
    return this.run('rename', async () => {
      const branch = await this.knownRef(ref, 'head')
      await this.must(['check-ref-format', '--branch', name])
      await this.must(['branch', '-m', branch.name, name])
    })
  }

  deleteTag(ref: string) {
    return this.run('delete', async () => {
      const tag = await this.knownRef(ref, 'tag')
      await this.must(['tag', '-d', tag.name])
    })
  }

  /** Checks out a local or remote branch, as the panel's branch menu does. */
  checkoutRef(ref: string) {
    return this.knownRef(ref).then(
      (branch) =>
        branch.kind === 'tag' ? this.checkoutCommit(branch.hash) : this.checkout(branch.name),
      () => null,
    )
  }

  /** Stops the merge, rebase, cherry-pick or revert under way, back to where it began. */
  abortOperation() {
    return this.run('abort', async () => {
      await this.ready()
      const under = this.repo && (await this.operationUnderWay(this.repo.gitDir))
      if (under) await this.must([under.kind, '--abort'])
    })
  }

  /** Goes on with it once its conflicts are resolved and staged, keeping git's message. */
  continueOperation() {
    return this.run('continue', async () => {
      await this.ready()
      const under = this.repo && (await this.operationUnderWay(this.repo.gitDir))
      if (!under) return
      await this.must(['-c', 'core.editor=true', under.kind, '--continue'])
    })
  }

  /**
   * What a merge or rebase may be given: a ref the repo lists, or a commit. A ref goes by its
   * short name ("feat", "origin/main"), as git's messages put it, unless another has it too.
   */
  private async revision(target: string): Promise<string> {
    if (target.startsWith('refs/')) {
      const refs = await this.graphRefs()
      const ref = refs.find((each) => each.ref === target)
      if (!ref) throw new ScmFailure({ message: `There’s no ${target} any more.`, detail: null })
      const shared = refs.some((each) => each !== ref && each.name === ref.name)
      return shared || ref.name.startsWith('-') ? ref.ref : ref.name
    }
    await this.knownCommit(target)
    return target
  }

  /** "origin/feat/x" as its remote and the branch's name there, for remotes with / too. */
  private async remoteOf(name: string) {
    const remotes = (await this.must(['remote'])).stdout.split('\n').filter(Boolean)
    const remote = remotes
      .filter((each) => name.startsWith(`${each}/`))
      .sort((a, b) => b.length - a.length)[0]
    if (!remote) throw new ScmFailure({ message: `There’s no remote for ${name}.`, detail: null })
    return { remote, name: name.slice(remote.length + 1) }
  }

  /**
   * A listed file's diff in `group`, as git prints it from its first hunk; a new file's is all
   * its lines, added. Cut short at MAX_SCM_DIFF_BYTES.
   */
  async diff(path: string, group: ScmGroup): Promise<ScmDiff | null> {
    const repo = this.repo
    const file = this.files[group].find((each) => each.path === path)
    if (!repo || !file) return null
    if (file.code === '?') return this.newFileDiff(repo.top, file)
    const paths = file.from ? [file.from, file.path] : [file.path]
    const args = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M']
    if (group === 'staged') args.push('--cached')
    const result = await this.git(repo.top, [...args, '--', ...paths], {
      maxBuffer: MAX_SCM_DIFF_BYTES,
    })
    return { path, group, ...diffBody(result.stdout, result.truncated) }
  }

  private async newFileDiff(top: string, file: ScmFile): Promise<ScmDiff> {
    const empty = {
      path: file.path,
      group: 'changes' as const,
      text: '',
      binary: false,
      truncated: false,
    }
    const handle = await open(join(top, file.path), 'r').catch(() => null)
    if (!handle) return empty
    try {
      const buffer = Buffer.alloc(MAX_SCM_DIFF_BYTES)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      const size = (await handle.stat()).size
      const bytes = buffer.subarray(0, bytesRead)
      if (bytes.subarray(0, 8000).includes(0)) return { ...empty, binary: true }
      const text = bytes.toString('utf8')
      const lines = text.split('\n')
      if (lines.at(-1) === '') lines.pop()
      const body = lines.map((line) => `+${line.replace(/\r$/, '')}`).join('\n')
      return {
        ...empty,
        text: `@@ -0,0 +1,${lines.length} @@\n${body}`,
        truncated: size > bytesRead,
      }
    } finally {
      await handle.close()
    }
  }
}
