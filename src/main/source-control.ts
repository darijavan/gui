import { EventEmitter } from 'node:events'
import { open, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { MAX_COMMIT_MESSAGE, MAX_SCM_DIFF_BYTES } from '../shared/bounded'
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
const IN_PROGRESS: [string, string][] = [
  ['MERGE_HEAD', 'a merge'],
  ['rebase-merge', 'a rebase'],
  ['rebase-apply', 'a rebase'],
  ['CHERRY_PICK_HEAD', 'a cherry-pick'],
  ['REVERT_HEAD', 'a revert'],
]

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

export class SourceControl extends EventEmitter<{ change: [state: ScmState] }> {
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

  dispose() {
    this.disposed = true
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
    for (const [file, what] of IN_PROGRESS)
      if (await stat(join(gitDir, file)).catch(() => null)) return what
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
    const out = result.stdout
    const binary = /^Binary files .* differ$/m.test(out)
    const start = out.search(/^@@/m)
    return {
      path,
      group,
      text: binary || start < 0 ? '' : out.slice(start),
      binary,
      truncated: result.truncated,
    }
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
