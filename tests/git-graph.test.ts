import { describe, expect, test } from 'bun:test'
import {
  diffBody,
  type GraphCommit,
  isCommitHash,
  isGraphQuery,
  isRefName,
  layoutGraph,
  matchesFind,
  parseCommitFiles,
  parseDetails,
  parseLog,
  parseRefs,
} from '../src/shared/git-graph'

const hash = (char: string) => char.repeat(40)
const commit = (id: string, ...parents: string[]) => ({ hash: id, parents })

describe('parseLog', () => {
  test('reads each commit, its parents, author, date and subject', () => {
    const out = [
      `${hash('a')}\x1f${hash('b')} ${hash('c')}\x1fAna\x1fana@example.com\x1f1700000000\x1fMerge feat\x1e`,
      `\n${hash('b')}\x1f\x1fBo\x1fbo@example.com\x1f1600000000\x1fFirst: with \x1f in it\x1e\n`,
    ].join('')
    expect(parseLog(out)).toEqual([
      {
        hash: hash('a'),
        parents: [hash('b'), hash('c')],
        author: 'Ana',
        email: 'ana@example.com',
        date: 1_700_000_000_000,
        subject: 'Merge feat',
      },
      {
        hash: hash('b'),
        parents: [],
        author: 'Bo',
        email: 'bo@example.com',
        date: 1_600_000_000_000,
        subject: 'First: with \x1f in it',
      },
    ])
  })

  test('skips what is not a commit', () => {
    expect(parseLog('')).toEqual([])
    expect(parseLog('warning: something\x1e')).toEqual([])
  })
})

describe('parseRefs', () => {
  test('branches, then remote ones, then tags; an annotated tag points at its commit', () => {
    const out = [
      `${hash('1')}\0\0refs/tags/v1`,
      `${hash('2')}\0${hash('3')}\0refs/tags/v2`,
      `${hash('4')}\0\0refs/remotes/origin/HEAD`,
      `${hash('4')}\0\0refs/remotes/origin/main`,
      `${hash('5')}\0\0refs/heads/feat/x`,
    ].join('\n')
    expect(parseRefs(out)).toEqual([
      { ref: 'refs/heads/feat/x', name: 'feat/x', kind: 'head', hash: hash('5') },
      { ref: 'refs/remotes/origin/main', name: 'origin/main', kind: 'remote', hash: hash('4') },
      { ref: 'refs/tags/v1', name: 'v1', kind: 'tag', hash: hash('1') },
      { ref: 'refs/tags/v2', name: 'v2', kind: 'tag', hash: hash('3') },
    ])
  })
})

describe('parseDetails', () => {
  test('reads the commit and its whole message', () => {
    const out = `${hash('a')}\x1f${hash('b')}\x1fAna\x1fa@x\x1f10\x1fCy\x1fc@x\x1f20\x1fSubject\n\nBody line\n\n`
    expect(parseDetails(out)).toEqual({
      hash: hash('a'),
      parents: [hash('b')],
      author: 'Ana',
      email: 'a@x',
      date: 10_000,
      committer: 'Cy',
      committerEmail: 'c@x',
      commitDate: 20_000,
      message: 'Subject\n\nBody line',
    })
  })

  test('null for anything else', () => {
    expect(parseDetails('fatal: bad object')).toBeNull()
  })
})

describe('parseCommitFiles', () => {
  test('pairs each change with its line counts, renames by where they went', () => {
    const nameStatus = [
      'M',
      'src/a.ts',
      'R087',
      'old.ts',
      'new.ts',
      'A',
      'logo.png',
      'D',
      'gone.md',
      '',
    ]
    const numstat = [
      '3\t1\tsrc/a.ts',
      '2\t2\t',
      'old.ts',
      'new.ts',
      '-\t-\tlogo.png',
      '0\t9\tgone.md',
      '',
    ]
    expect(parseCommitFiles(nameStatus.join('\0'), numstat.join('\0'))).toEqual([
      { path: 'src/a.ts', from: null, code: 'M', added: 3, deleted: 1 },
      { path: 'new.ts', from: 'old.ts', code: 'R', added: 2, deleted: 2 },
      { path: 'logo.png', from: null, code: 'A', added: null, deleted: null },
      { path: 'gone.md', from: null, code: 'D', added: 0, deleted: 9 },
    ])
  })
})

describe('diffBody', () => {
  test('from the first hunk; nothing for a binary file', () => {
    expect(
      diffBody('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n', false).text,
    ).toBe('@@ -1 +1 @@\n-a\n+b\n')
    expect(diffBody('Binary files a/x and b/x differ\n', true)).toEqual({
      text: '',
      binary: true,
      truncated: true,
    })
  })
})

describe('validation', () => {
  test('commit hashes are full, lower-case hex', () => {
    expect(isCommitHash(hash('a'))).toBe(true)
    expect(isCommitHash('f'.repeat(64))).toBe(true)
    expect(isCommitHash('abc1234')).toBe(false)
    expect(isCommitHash(`${hash('a')} --all`)).toBe(false)
    expect(isCommitHash('HEAD')).toBe(false)
  })

  test('refs are branches, remote branches or tags, in full', () => {
    expect(isRefName('refs/heads/feat/x')).toBe(true)
    expect(isRefName('refs/remotes/origin/main')).toBe(true)
    expect(isRefName('refs/tags/v1.0')).toBe(true)
    expect(isRefName('main')).toBe(false)
    expect(isRefName('--output=/tmp/x')).toBe(false)
    expect(isRefName('refs/heads/a..b')).toBe(false)
    expect(isRefName('refs/stash')).toBe(false)
  })

  test('a query asks for some refs or all, and a sensible number of commits', () => {
    expect(isGraphQuery({ refs: null, remotes: true, limit: 300 })).toBe(true)
    expect(isGraphQuery({ refs: ['refs/heads/main'], remotes: false, limit: 1 })).toBe(true)
    expect(isGraphQuery({ refs: ['main'], remotes: false, limit: 1 })).toBe(false)
    expect(isGraphQuery({ refs: null, remotes: true, limit: 0 })).toBe(false)
    expect(isGraphQuery({ refs: null, remotes: true, limit: 1e9 })).toBe(false)
    expect(isGraphQuery({ refs: null, limit: 10 })).toBe(false)
  })
})

describe('layoutGraph', () => {
  test('a straight history is one lane', () => {
    const layout = layoutGraph([commit('c', 'b'), commit('b', 'a'), commit('a')])
    expect(layout.lanes).toBe(1)
    expect(layout.rows.map((row) => row.lane)).toEqual([0, 0, 0])
    // The tip has nothing above it; the root nothing below.
    expect(layout.rows[0]?.up).toEqual([])
    expect(layout.rows[2]?.down).toEqual([])
    expect(layout.rows[1]?.up).toEqual([{ from: 0, to: 0, color: 0 }])
  })

  test('a merge opens a lane for what it merged, which ends where the branch began', () => {
    //  m      merge of b2 into a1
    //  |\
    //  a1 |
    //  |  b2
    //  |/
    //  o
    const layout = layoutGraph([
      commit('m', 'a1', 'b2'),
      commit('a1', 'o'),
      commit('b2', 'o'),
      commit('o'),
    ])
    const [m, a1, b2, o] = layout.rows
    expect(layout.lanes).toBe(2)
    expect(m?.lane).toBe(0)
    expect(m?.down).toEqual([
      { from: 0, to: 0, color: 0 },
      { from: 0, to: 1, color: 1 },
    ])
    expect(a1?.lane).toBe(0)
    expect(b2?.lane).toBe(1)
    expect(b2?.color).toBe(1)
    // Both lanes wait for o and meet at its dot.
    expect(o?.lane).toBe(0)
    expect(o?.up).toEqual([
      { from: 0, to: 0, color: 0 },
      { from: 1, to: 0, color: 1 },
    ])
  })

  test('a second branch tip takes the first free lane, with a color of its own', () => {
    const layout = layoutGraph([commit('x', 'o'), commit('y', 'o'), commit('o')])
    expect(layout.rows.map((row) => row.lane)).toEqual([0, 1, 0])
    expect(layout.rows.map((row) => row.color)).toEqual([0, 1, 0])
    // While y's row draws, x's lane passes by it.
    expect(layout.rows[1]?.down).toContainEqual({ from: 0, to: 0, color: 0 })
  })

  test('a freed lane is used again, and lanes past the last in use are dropped', () => {
    const layout = layoutGraph([
      commit('m', 'a', 'b'),
      commit('b', 'o'),
      commit('a', 'o'),
      commit('o', 'r'),
      commit('t', 'r'),
      commit('r'),
    ])
    expect(layout.rows.map((row) => row.lane)).toEqual([0, 1, 0, 0, 1, 0])
    expect(layout.rows[3]?.lanes).toBe(2)
  })

  test('a parent past the commits read leaves its lane running off the bottom', () => {
    const layout = layoutGraph([commit('b', 'a')])
    expect(layout.rows[0]?.down).toEqual([{ from: 0, to: 0, color: 0 }])
  })
})

describe('matchesFind', () => {
  const found: GraphCommit = {
    hash: `abc${'0'.repeat(37)}`,
    parents: [],
    author: 'Ana Lima',
    email: 'ana@example.com',
    date: 0,
    subject: 'Fix the login form',
  }
  test('by subject, author, email, the start of its hash, or a ref on it', () => {
    expect(matchesFind(found, [], 'LOGIN')).toBe(true)
    expect(matchesFind(found, [], 'lima')).toBe(true)
    expect(matchesFind(found, [], 'example.com')).toBe(true)
    expect(matchesFind(found, [], 'abc0')).toBe(true)
    expect(
      matchesFind(
        found,
        [{ ref: 'refs/tags/v2', name: 'v2', kind: 'tag', hash: found.hash }],
        'v2',
      ),
    ).toBe(true)
    expect(matchesFind(found, [], '000')).toBe(false)
    expect(matchesFind(found, [], '  ')).toBe(false)
  })
})
