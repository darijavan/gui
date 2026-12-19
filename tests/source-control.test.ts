import { describe, expect, test } from 'bun:test'
import { MAX_SCM_FILES } from '../src/shared/bounded'
import {
  boundedFiles,
  fileTree,
  isBranchName,
  isScmPath,
  isScmTarget,
  parseBranches,
  parseStatus,
  scmError,
} from '../src/shared/source-control'

const status = (...entries: string[]) => `${entries.join('\0')}\0`

describe('parseStatus', () => {
  test('reads the branch, its upstream and how far apart they are', () => {
    const parsed = parseStatus(
      status(
        '# branch.oid 0123456789abcdef0123456789abcdef01234567',
        '# branch.head main',
        '# branch.upstream origin/main',
        '# branch.ab +2 -3',
      ),
    )
    expect(parsed).toMatchObject({
      branch: 'main',
      head: '0123456',
      upstream: 'origin/main',
      ahead: 2,
      behind: 3,
    })
  })

  test('a repo before its first commit, and a detached HEAD, have no head or branch', () => {
    expect(parseStatus(status('# branch.oid (initial)', '# branch.head main')).head).toBeNull()
    expect(
      parseStatus(status('# branch.oid abcdef1234', '# branch.head (detached)')).branch,
    ).toBeNull()
  })

  test('lists a file under each side it changed on', () => {
    const parsed = parseStatus(
      status(
        '1 MM N... 100644 100644 100644 aaaa bbbb src/both sides.ts',
        '1 A. N... 000000 100644 100644 0000 cccc added.ts',
        '1 .D N... 100644 100644 000000 dddd dddd gone.ts',
      ),
    )
    expect(parsed.staged).toEqual([
      { path: 'src/both sides.ts', from: null, code: 'M' },
      { path: 'added.ts', from: null, code: 'A' },
    ])
    expect(parsed.changes).toEqual([
      { path: 'src/both sides.ts', from: null, code: 'M' },
      { path: 'gone.ts', from: null, code: 'D' },
    ])
  })

  test('a rename keeps where it came from, which is the next entry', () => {
    const parsed = parseStatus(
      status(
        '2 R. N... 100644 100644 100644 aaaa aaaa R100 new name.ts',
        'old name.ts',
        '? after.txt',
      ),
    )
    expect(parsed.staged).toEqual([{ path: 'new name.ts', from: 'old name.ts', code: 'R' }])
    expect(parsed.changes).toEqual([{ path: 'after.txt', from: null, code: '?' }])
  })

  test('untracked files are changes and conflicts are merge changes', () => {
    const parsed = parseStatus(
      status('? notes.md', 'u UU N... 100644 100644 100644 100644 aaaa bbbb cccc both.ts'),
    )
    expect(parsed.changes).toEqual([{ path: 'notes.md', from: null, code: '?' }])
    expect(parsed.conflicts).toEqual([{ path: 'both.ts', from: null, code: 'U' }])
    expect(parsed.staged).toEqual([])
  })
})

describe('boundedFiles', () => {
  test('sorts by path and counts what it leaves out', () => {
    const files = Array.from({ length: MAX_SCM_FILES + 3 }, (_, i) => ({
      path: `f${String(MAX_SCM_FILES + 3 - i).padStart(6, '0')}`,
      from: null,
      code: 'M' as const,
    }))
    const bounded = boundedFiles(files)
    expect(bounded.files).toHaveLength(MAX_SCM_FILES)
    expect(bounded.more).toBe(3)
    expect(bounded.files[0]?.path).toBe('f000001')
  })
})

describe('parseBranches', () => {
  test('local branches first, then remote ones without their HEAD', () => {
    const out = [
      ' \0refs/remotes/origin/HEAD',
      ' \0refs/remotes/origin/main',
      '*\0refs/heads/main',
      ' \0refs/heads/feature/x',
      '',
    ].join('\n')
    expect(parseBranches(out)).toEqual([
      { name: 'main', remote: false, current: true },
      { name: 'feature/x', remote: false, current: false },
      { name: 'origin/main', remote: true, current: false },
    ])
  })
})

describe('scmError', () => {
  test("is git's first line, with all of it as the detail when there's more", () => {
    expect(scmError('fatal: not a git repository\n')).toEqual({
      message: 'not a git repository',
      detail: null,
    })
    const hook = 'error: hook declined\nline two\n'
    expect(scmError(hook)).toEqual({ message: 'hook declined', detail: hook })
    expect(scmError('').message).toBe('Git stopped without saying why.')
  })
})

describe('what the page may send', () => {
  test('paths stay inside the work tree', () => {
    expect(isScmPath('src/a.ts')).toBe(true)
    expect(isScmPath('a file with spaces.md')).toBe(true)
    for (const bad of ['', '/etc/passwd', 'C:/x', 'a\\b', '../x', 'a/../../x', 'a//b', 'a\0b'])
      expect(isScmPath(bad)).toBe(false)
  })

  test('a target names a group and at least one path', () => {
    expect(isScmTarget({ group: 'staged', paths: ['a'] })).toBe(true)
    expect(isScmTarget({ group: 'staged', paths: [] })).toBe(false)
    expect(isScmTarget({ group: 'other', paths: ['a'] })).toBe(false)
    expect(isScmTarget({ group: 'changes', paths: ['../a'] })).toBe(false)
  })

  test("a branch name can't be read as an option or a range", () => {
    expect(isBranchName('feature/x')).toBe(true)
    expect(isBranchName('origin/main')).toBe(true)
    for (const bad of ['', '-f', '--force', 'a..b', 'a b', 'a~1', 'a^', 'a:b'])
      expect(isBranchName(bad)).toBe(false)
  })
})

describe('fileTree', () => {
  const file = (path: string) => ({ path, from: null, code: 'M' as const })
  /** The tree as names, folders with their children */
  const shape = (nodes: ReturnType<typeof fileTree>): unknown[] =>
    nodes.map((node) =>
      node.kind === 'folder' ? { [node.name]: shape(node.children) } : node.file.path,
    )

  test('folders first, then files, each by name; a folder with one folder in it is one row', () => {
    const tree = fileTree(
      [
        'b.ts',
        'src/main/z.ts',
        'src/main/a.ts',
        'src/shared/types.ts',
        'A.md',
        'docs/x/y/z.md',
      ].map(file),
    )
    expect(shape(tree)).toEqual([
      { 'docs/x/y': ['docs/x/y/z.md'] },
      { src: [{ main: ['src/main/a.ts', 'src/main/z.ts'] }, { shared: ['src/shared/types.ts'] }] },
      'A.md',
      'b.ts',
    ])
  })

  test('a folder acts on every file in it, however deep', () => {
    const [src] = fileTree(['src/a.ts', 'src/main/b.ts', 'other.ts'].map(file))
    expect(src?.kind === 'folder' && src.paths.sort()).toEqual(['src/a.ts', 'src/main/b.ts'])
    const [chain] = fileTree(['a/b/c.ts'].map(file))
    expect(chain?.kind === 'folder' && [chain.name, chain.path, chain.paths]).toEqual([
      'a/b',
      'a/b',
      ['a/b/c.ts'],
    ])
  })
})
