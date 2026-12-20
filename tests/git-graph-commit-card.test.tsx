import { afterAll, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { GraphRef } from '../src/shared/git-graph'

// The renderer's modules reach for `window.gui` as they load; provide a minimal stand-in.
const realWindow = globalThis.window
globalThis.window = {
  gui: { getSymbols: () => Promise.resolve({}) },
} as unknown as Window & typeof globalThis
afterAll(() => {
  globalThis.window = realWindow
})

const { CommitCardBody } = await import('../src/renderer/src/git-graph/commit-card')

const hash = 'a5bdaf49'.padEnd(40, '0')
const refs: GraphRef[] = [
  { ref: 'refs/heads/main', name: 'main', kind: 'head', hash },
  { ref: 'refs/remotes/origin/main', name: 'origin/main', kind: 'remote', hash },
]
const text = (html: string) => html.replace(/<[^>]+>/g, '\n').replace(/\n+/g, '|')

// Over a commit's dot: which commit, whether HEAD has it, and the branches that do
test('the card says whether HEAD has the commit, and lists the branches that do', () => {
  const html = renderToStaticMarkup(
    <CommitCardBody
      hash={hash}
      color={0}
      refs={refs}
      contains={{ head: true, refs: ['refs/heads/main', 'refs/remotes/origin/main'] }}
    />,
  )
  expect(text(html)).toContain('|Commit a5bdaf4|')
  expect(text(html)).toContain('This commit is included in HEAD')
  expect(text(html)).toContain('|Branches:|main|origin/main|')
})

test('a commit no branch and not HEAD has says so', () => {
  const html = text(
    renderToStaticMarkup(
      <CommitCardBody hash={hash} color={0} refs={refs} contains={{ head: false, refs: [] }} />,
    ),
  )
  expect(html).toContain('This commit isn’t included in HEAD')
  expect(html).toContain('No branch has this commit')
})

// A commit every branch has (the first, in a repo with hundreds) keeps its card small
test('past MAX_CARD_BRANCHES, the card says how many more branches have the commit', async () => {
  const { MAX_CARD_BRANCHES } = await import('../src/shared/bounded')
  const many: GraphRef[] = Array.from({ length: MAX_CARD_BRANCHES + 3 }, (_, i) => ({
    ref: `refs/heads/b${i}`,
    name: `b${i}`,
    kind: 'head',
    hash,
  }))
  const html = text(
    renderToStaticMarkup(
      <CommitCardBody
        hash={hash}
        color={0}
        refs={many}
        contains={{ head: true, refs: many.map((ref) => ref.ref) }}
      />,
    ),
  )
  expect(html).toContain(`|b${MAX_CARD_BRANCHES - 1}|`)
  expect(html).not.toContain(`|b${MAX_CARD_BRANCHES}|`)
  expect(html).toContain('and 3 more')
})
