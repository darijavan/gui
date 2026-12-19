import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { waitFor } from './helpers/env'
import { git } from './helpers/fixtures'
import { expect, test } from './helpers/test'

/** Screenshots only on request (GUI_E2E_SHOTS=1), like the session helper's. */
async function shot(page: Page, name: string) {
  if (process.env.GUI_E2E_SHOTS !== '1') return
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

// The Git Graph window (main/git-graph-window.ts) opens from the source control panel and
// shows the project's history: each commit with its branches and tags, a merge's two lines
// meeting, and under a chosen commit, its files and their diffs. It changes nothing.
test('the Git Graph shows the history, and a commit’s files and diffs', async ({ launch }) => {
  const session = await launch({ fixture: 'vite' })
  const { root } = session.fixture
  const main = git(root, 'rev-parse', '--abbrev-ref', 'HEAD').trim()
  git(root, 'switch', '--quiet', '-c', 'feat/notes')
  writeFileSync(join(root, 'NOTES.md'), '# Notes\n\nA line from the branch.\n')
  git(root, 'add', 'NOTES.md')
  git(root, 'commit', '--quiet', '-m', 'Add notes')
  git(root, 'switch', '--quiet', main)
  writeFileSync(join(root, 'CHANGES.md'), 'One change.\n')
  git(root, 'add', 'CHANGES.md')
  git(root, 'commit', '--quiet', '-m', 'Add changes')
  git(root, 'merge', '--quiet', '--no-ff', '-m', 'Merge notes', 'feat/notes')
  git(root, '-c', 'tag.gpgSign=false', 'tag', '-a', 'v1', '-m', 'Version 1')
  const refs = () => git(root, 'rev-parse', 'feat/notes', 'v1')
  const before = refs()

  await session.chrome.evaluate(() => window.gui.toggleSourceControl())
  const panel = await waitFor(
    () =>
      session.app
        .context()
        .pages()
        .find((page) => page.url().endsWith('/source-control.html')),
    'the source control panel',
  )
  await panel.getByRole('button', { name: 'Open Git Graph' }).click()
  const graph = await waitFor(
    () =>
      session.app
        .context()
        .pages()
        .find((page) => page.url().endsWith('/git-graph.html')),
    'the Git Graph window',
    { timeout: 30_000 },
  )
  await graph.waitForFunction(() => 'gui' in window)

  const merge = graph.getByRole('button', { name: /Merge notes/ })
  await expect(merge).toBeVisible()
  for (const subject of ['Add changes', 'Add notes', 'fixture'])
    await expect(graph.getByRole('button', { name: new RegExp(subject) })).toBeVisible()
  await expect(merge.getByTitle(`${main} (checked out)`)).toBeVisible()
  await expect(merge.getByTitle('Tag v1')).toBeVisible()
  await expect(
    graph.getByRole('button', { name: /Add notes/ }).getByTitle('Branch feat/notes'),
  ).toBeVisible()
  await shot(graph, 'git-graph')

  // A merge's files are against its first parent: only what the branch brought.
  await merge.click()
  const details = graph.getByRole('region', { name: /^Commit / })
  await expect(details.getByText('1 file changed (against the first parent)')).toBeVisible()
  await expect(details.getByText('Merge notes', { exact: true })).toBeVisible()
  await details.getByRole('button', { name: /NOTES\.md/ }).click()
  await expect(details.getByText('+A line from the branch.')).toBeVisible()
  await shot(graph, 'git-graph-details')

  // Find goes to a match; the arrow keys move from commit to commit.
  await graph.getByLabel('Find commits').fill('changes')
  await expect(graph.getByText('1 of 1')).toBeVisible()
  await merge.focus()
  await graph.keyboard.press('ArrowDown')
  await expect(graph.getByRole('button', { name: /Add changes/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )

  // A new commit shows without asking: the window reads the log again once HEAD moves.
  writeFileSync(join(root, 'LATER.md'), 'Later.\n')
  git(root, 'add', 'LATER.md')
  git(root, 'commit', '--quiet', '-m', 'Add later')
  await graph.bringToFront()
  await expect(graph.getByRole('button', { name: /Add later/ })).toBeVisible({ timeout: 15_000 })

  // Reading only: the branch and tag are where they were.
  expect(refs()).toBe(before)
})
