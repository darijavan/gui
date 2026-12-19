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
})
