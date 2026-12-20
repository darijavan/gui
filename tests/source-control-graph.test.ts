import { afterAll, beforeAll, describe, expect, mock, setDefaultTimeout, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from '../src/main/process'

// Starting git takes several times longer on Windows: past bun's 5 seconds, with nothing wrong.
if (process.platform === 'win32') setDefaultTimeout(30_000)

// The Git Graph's reads (main/source-control.ts) with real git on a temp repo. Git runs only
// in a trusted folder, and with the login shell's environment: here, this process's.
const actualShellEnv = { ...(await import('../src/main/shell-env')) }
mock.module('../src/main/shell-env', () => ({
  ...actualShellEnv,
  getShellEnv: async () => ({ PATH: process.env.PATH }),
}))
const actualTrust = { ...(await import('../src/main/trust')) }
mock.module('../src/main/trust', () => ({ ...actualTrust, isTrusted: async () => true }))
const { SourceControl } = await import('../src/main/source-control')
const { developerTools } = await import('../src/main/developer-tools')
const gitRuns = await developerTools.gitAvailable()

let root = ''
const git = (...args: string[]) =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Ana',
      '-c',
      'user.email=ana@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.autocrlf=false',
      ...args,
    ],
    { cwd: root, encoding: 'utf8' },
  ).trim()
const commitFile = (file: string, text: string, message: string, date: number) => {
  writeFileSync(join(root, file), text)
  git('add', '-A')
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Ana',
      '-c',
      'user.email=ana@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.autocrlf=false',
      'commit',
      '-q',
      '-m',
      message,
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: `${date} +0000`,
        GIT_COMMITTER_DATE: `${date} +0000`,
      },
    },
  )
  return git('rev-parse', 'HEAD')
}

const scm = () =>
  new SourceControl(root, {
    env: async () => ({ PATH: process.env.PATH }),
    confirm: async () => false,
  })

const hashes: Record<string, string> = {}

describe.skipIf(!gitRuns)('the Git Graph’s reads', () => {
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'gui-graph-'))
    git('init', '-q', '-b', 'main')
    hashes.first = commitFile('a.txt', 'one\n', 'First', 1_700_000_000)
    git('switch', '-q', '-c', 'feat')
    hashes.feat = commitFile('b.txt', 'feature\n', 'Add b', 1_700_000_100)
    git('switch', '-q', 'main')
    hashes.second = commitFile('a.txt', 'one\ntwo\n', 'Second', 1_700_000_200)
    git('merge', '-q', '--no-ff', '-m', 'Merge feat', 'feat')
    hashes.merge = git('rev-parse', 'HEAD')
    git('tag', '-a', 'v1', '-m', 'Version 1')
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  test('the log lists every branch newest first, with its refs and HEAD', async () => {
    const log = await scm().log({ refs: null, remotes: true, limit: 50 })
    expect(log?.commits.map((commit) => commit.subject)).toEqual([
      'Merge feat',
      'Second',
      'Add b',
      'First',
    ])
    expect(log?.commits[0]?.parents).toEqual([hashes.second, hashes.feat])
    expect(log?.head).toBe(hashes.merge)
    expect(log?.branch).toBe('main')
    expect(log?.more).toBe(false)
    // The annotated tag points at the merge, not its tag object.
    expect(log?.refs).toContainEqual({
      ref: 'refs/tags/v1',
      name: 'v1',
      kind: 'tag',
      hash: hashes.merge,
    })
    expect(log?.refs).toContainEqual({
      ref: 'refs/heads/feat',
      name: 'feat',
      kind: 'head',
      hash: hashes.feat,
    })
  })

  test('a limit stops the log and says there is more; a branch filter keeps to its history', async () => {
    const source = scm()
    const short = await source.log({ refs: null, remotes: true, limit: 2 })
    expect(short?.commits).toHaveLength(2)
    expect(short?.more).toBe(true)
    const feat = await source.log({ refs: ['refs/heads/feat'], remotes: true, limit: 50 })
    expect(feat?.commits.map((commit) => commit.subject)).toEqual(['Add b', 'First'])
    // A ref the repo doesn't have is left out: every branch shows.
    const unknown = await source.log({ refs: ['refs/heads/nope'], remotes: true, limit: 50 })
    expect(unknown?.commits).toHaveLength(4)
  })

  test('a commit’s details: its message, and its files against its first parent', async () => {
    const details = await scm().commitDetails(hashes.merge ?? '')
    expect(details?.message).toBe('Merge feat')
    expect(details?.files).toEqual([{ path: 'b.txt', from: null, code: 'A', added: 1, deleted: 0 }])
    const first = await scm().commitDetails(hashes.first ?? '')
    expect(first?.parents).toEqual([])
    expect(first?.files.map((file) => file.path)).toEqual(['a.txt'])
  })

  test('a file’s diff in a commit, the first commit’s included; none for a file it didn’t change', async () => {
    const source = scm()
    expect((await source.commitDiff(hashes.second ?? '', 'a.txt'))?.text).toBe(
      '@@ -1 +1,2 @@\n one\n+two\n',
    )
    expect((await source.commitDiff(hashes.first ?? '', 'a.txt'))?.text).toBe(
      '@@ -0,0 +1 @@\n+one\n',
    )
    expect(await source.commitDiff(hashes.second ?? '', 'b.txt')).toBeNull()
  })

  test('the version changes when a branch moves', async () => {
    const source = scm()
    const before = await source.graphVersion()
    git('branch', 'moved', hashes.first ?? '')
    expect(await source.graphVersion()).not.toBe(before)
    git('branch', '-D', 'moved')
  })

  test('which branches have a commit, and whether HEAD does', async () => {
    const source = scm()
    expect(await source.commitContains(hashes.feat ?? '')).toEqual({
      head: true,
      refs: ['refs/heads/feat', 'refs/heads/main'],
    })
    git('switch', '-q', '-c', 'side', hashes.first ?? '')
    const side = commitFile('c.txt', 'side\n', 'Side', 1_700_000_300)
    git('switch', '-q', 'main')
    expect(await source.commitContains(side)).toEqual({ head: false, refs: ['refs/heads/side'] })
    git('branch', '-D', 'side')
  })
})

// The Git Graph's actions, each on a repo of its own: main, then a feature branch off it.
describe.skipIf(!gitRuns)('the Git Graph’s actions', () => {
  const made: string[] = []
  afterAll(() => {
    for (const dir of made) rmSync(dir, { recursive: true, force: true })
  })

  /** A repo with `first` and `second` on main, and `feat` (one commit) off `first`. */
  function repo() {
    root = mkdtempSync(join(tmpdir(), 'gui-graph-actions-'))
    made.push(root)
    git('init', '-q', '-b', 'main')
    // Its own identity and no signing: the actions commit and tag with the repo's config.
    for (const [key, value] of [
      ['user.name', 'Ana'],
      ['user.email', 'ana@example.com'],
      ['commit.gpgsign', 'false'],
      ['tag.gpgSign', 'false'],
      ['core.autocrlf', 'false'],
    ] as const)
      git('config', key, value)
    const first = commitFile('a.txt', 'one\n', 'First', 1_700_000_000)
    git('switch', '-q', '-c', 'feat')
    const feat = commitFile('b.txt', 'feature\n', 'Add b', 1_700_000_100)
    git('switch', '-q', 'main')
    const second = commitFile('a.txt', 'one\ntwo\n', 'Second', 1_700_000_200)
    const source = scm()
    return { first, feat, second, source, dir: root }
  }
  const errorOf = (source: ReturnType<typeof scm>) =>
    source.state.kind === 'repo' ? source.state.error : null
  const subjects = (rev = 'HEAD') => git('log', '--format=%s', rev).split('\n')

  test('a branch or tag at a commit; a checkout there detaches HEAD', async () => {
    const { first, source } = repo()
    await source.branchAt('topic', first, false)
    expect(git('rev-parse', 'topic')).toBe(first)
    expect(git('branch', '--show-current')).toBe('main')
    await source.branchAt('topic2', first, true)
    expect(git('branch', '--show-current')).toBe('topic2')
    await source.tag('v1', first, 'Version 1')
    expect(git('cat-file', '-t', 'v1')).toBe('tag')
    expect(git('rev-parse', 'v1^{commit}')).toBe(first)
    await source.tag('light', first, null)
    expect(git('cat-file', '-t', 'light')).toBe('commit')
    await source.checkoutCommit(first)
    expect(git('branch', '--show-current')).toBe('')
    expect(errorOf(source)).toBeNull()
  })

  test('a bad name fails in git’s words, and nothing is made', async () => {
    const { first, source } = repo()
    await source.branchAt('has space', first, false)
    expect(errorOf(source)?.message).toBeTruthy()
    expect(git('branch', '--list', 'has*')).toBe('')
  })

  test('merge, with a merge commit always or only when it must', async () => {
    const { feat, source } = repo()
    await source.merge('refs/heads/feat', false)
    expect(git('rev-list', '--parents', '-n', '1', 'HEAD').split(' ')).toHaveLength(3)
    expect(subjects()).toContain('Add b')
    // Fast-forwarding feat to main, then asking for a merge commit anyway.
    git('switch', '-q', 'feat')
    git('reset', '-q', '--hard', feat)
    git('switch', '-q', '-c', 'ahead')
    commitFile('c.txt', 'c\n', 'Add c', 1_700_000_300)
    git('switch', '-q', 'feat')
    await source.merge('refs/heads/ahead', true)
    expect(subjects()[0]).toMatch(/^Merge branch 'ahead'/)
  })

  test('rebase makes the branch’s commits again on top of another', async () => {
    const { second, source } = repo()
    git('switch', '-q', 'feat')
    await source.rebase('refs/heads/main')
    expect(subjects()).toEqual(['Add b', 'Second', 'First'])
    expect(git('rev-parse', 'HEAD~1')).toBe(second)
  })

  test('cherry-pick and revert make new commits on HEAD', async () => {
    const { feat, second, source } = repo()
    await source.cherryPick(feat)
    expect(subjects()[0]).toBe('Add b')
    await source.revert(second)
    expect(subjects()[0]).toBe('Revert "Second"')
    expect(git('show', 'HEAD:a.txt')).toBe('one')
  })

  test('reset: soft keeps the changes staged, mixed in the files, hard nowhere', async () => {
    const { first, second, source } = repo()
    await source.reset(first, 'soft')
    expect(git('diff', '--cached', '--name-only')).toBe('a.txt')
    git('reset', '-q', '--hard', second)
    await source.reset(first, 'mixed')
    expect(git('diff', '--cached', '--name-only')).toBe('')
    expect(git('diff', '--name-only')).toBe('a.txt')
    git('reset', '-q', '--hard', second)
    await source.reset(first, 'hard')
    expect(git('status', '--porcelain')).toBe('')
    expect(git('rev-parse', 'HEAD')).toBe(first)
  })

  test('a branch with commits nothing else has is deleted only when forced', async () => {
    const { source } = repo()
    await source.deleteBranch('refs/heads/feat', false)
    expect(errorOf(source)?.message).toMatch(/not fully merged/)
    expect(git('branch', '--list', 'feat')).not.toBe('')
    await source.deleteBranch('refs/heads/feat', true)
    expect(git('branch', '--list', 'feat')).toBe('')
  })

  test('a branch is renamed, a tag deleted; a ref the repo hasn’t is refused', async () => {
    const { first, source } = repo()
    await source.renameBranch('refs/heads/feat', 'feature')
    expect(git('branch', '--list', 'feature')).not.toBe('')
    git('tag', 'v1', first)
    await source.deleteTag('refs/tags/v1')
    expect(git('tag', '--list')).toBe('')
    await source.deleteTag('refs/tags/nope')
    expect(errorOf(source)?.message).toBe('There’s no refs/tags/nope any more.')
  })

  test('a conflicting merge stops; abort goes back, and continue finishes it once resolved', async () => {
    const { second, source } = repo()
    git('switch', '-q', 'feat')
    commitFile('a.txt', 'one\nfeat\n', 'Feat edits a', 1_700_000_400)
    git('switch', '-q', 'main')
    await source.merge('refs/heads/feat', false)
    expect(source.state.kind === 'repo' && source.state.operation).toBe('a merge')
    await source.abortOperation()
    expect(source.state.kind === 'repo' && source.state.operation).toBeNull()
    expect(git('rev-parse', 'HEAD')).toBe(second)

    await source.merge('refs/heads/feat', false)
    writeFileSync(join(root, 'a.txt'), 'one\ntwo\nfeat\n')
    git('add', 'a.txt')
    await source.continueOperation()
    expect(source.state.kind === 'repo' && source.state.operation).toBeNull()
    expect(subjects()[0]).toMatch(/^Merge branch 'feat'/)
  })
})
