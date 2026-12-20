import { afterAll, expect, mock, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { GraphFile } from '../src/shared/git-graph'

// The renderer's modules reach for `window.gui` as they load; provide a minimal stand-in.
const realWindow = globalThis.window
globalThis.window = {
  gui: { getSymbols: () => Promise.resolve({}) },
} as unknown as Window & typeof globalThis
afterAll(() => {
  globalThis.window = realWindow
})

// Icons load through Vite; they draw nothing here.
mock.module('../src/renderer/src/source-control/file-icon', () => ({
  FileIcon: () => null,
  FolderIcon: () => null,
}))

const { FileTree } = await import('../src/renderer/src/git-graph/details')

const file = (path: string): GraphFile => ({ path, from: null, code: 'M', added: 3, deleted: 1 })

// A commit's files sit in their folders, open, with folders first and each file's counts kept
test('a commit’s files show as a tree of their folders', () => {
  const html = renderToStaticMarkup(
    <FileTree
      files={['src/main/a.ts', 'src/b.ts', 'README.md'].map(file)}
      load={() => Promise.resolve(null)}
    />,
  )
  const text = html.replace(/<[^>]+>/g, '\n').replace(/\n+/g, '|')
  expect(text).toContain('|src|main|a.ts|+3| |−1|M|b.ts|')
  expect(text.indexOf('README.md')).toBeGreaterThan(text.indexOf('b.ts'))
  // In the tree, a file's folder is its row above, not text beside its name.
  expect(text).not.toContain('src/main')
})

// As a list, each file is one row in the commit's order, its folder beside its name
test('as a list, a commit’s files show flat, each with its folder', () => {
  const html = renderToStaticMarkup(
    <FileTree
      files={['src/main/a.ts', 'README.md'].map(file)}
      load={() => Promise.resolve(null)}
      view="list"
    />,
  )
  const text = html.replace(/<[^>]+>/g, '\n').replace(/\n+/g, '|')
  expect(text).toContain('|a.ts|src/main|+3| |−1|M|README.md|')
  expect(html).not.toContain('aria-expanded="true"')
})
