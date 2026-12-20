import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import { waitFor } from './helpers/env'
import { git } from './helpers/fixtures'
import { chooseFromMenuOpenedBy as chooseFromMenu } from './helpers/menus'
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

  // Resting on a commit's dot: a card says whether HEAD has it, and which branches do.
  await graph
    .getByRole('button', { name: /Add notes/ })
    .locator('circle[r="8"]')
    .hover()
  const card = graph.getByRole('tooltip')
  await expect(card.getByText('This commit is included in HEAD')).toBeVisible()
  await expect(card.getByTitle('Branch feat/notes')).toBeVisible()
  await expect(card.getByTitle(`${main} (checked out)`)).toBeVisible()
  await shot(graph, 'git-graph-card')
  await graph.mouse.move(600, 600)
  await expect(card).toBeHidden()

  // A merge's files are against its first parent: only what the branch brought.
  await merge.click()
  const details = graph.getByRole('region', { name: /^Commit / })
  await expect(details.getByText('1 file changed (against the first parent)')).toBeVisible()
  await expect(details.getByText('Merge notes', { exact: true })).toBeVisible()
  // The details open right under the commit's row, and the commits after it move down.
  const rowBox = await merge.boundingBox()
  const detailsBox = await details.boundingBox()
  const nextBox = await graph.getByRole('button', { name: /Add changes/ }).boundingBox()
  expect(Math.abs((detailsBox?.y ?? 0) - ((rowBox?.y ?? 0) + (rowBox?.height ?? 0)))).toBeLessThan(
    2,
  )
  expect(nextBox?.y ?? 0).toBeGreaterThanOrEqual(
    (detailsBox?.y ?? 0) + (detailsBox?.height ?? 0) - 1,
  )
  // The files show as a tree or as a list, as chosen on the right.
  await expect(details.getByRole('button', { name: 'View as tree' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await details.getByRole('button', { name: 'View as list' }).click()
  await expect(details.getByRole('button', { name: 'View as list' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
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

/**
 * Answers the window's next native message boxes, in order, as the user would have: the
 * button pressed (by index) and the checkbox. Returns the messages they asked.
 */
async function answerDialogs(
  app: ElectronApplication,
  answers: { response: number; checkboxChecked?: boolean }[],
) {
  await app.evaluate(({ dialog }, queue) => {
    const store = globalThis as unknown as { guiAsked?: string[] }
    store.guiAsked = []
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as { message: string }
      store.guiAsked?.push(options.message)
      const next = queue.shift() ?? { response: 1 }
      return { response: next.response, checkboxChecked: next.checkboxChecked ?? false }
    }) as typeof dialog.showMessageBox
  }, answers)
}

const asked = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as { guiAsked?: string[] }).guiAsked ?? [])

// The graph's right-click actions change the repo as the user's own git would, asking first
// where work could be lost or history rewritten; a merge that stops for its conflicts can be
// stopped from the window.
test('the Git Graph’s right-click actions branch, merge and reset, asking first', async ({
  launch,
}) => {
  const session = await launch({ fixture: 'vite' })
  const { root } = session.fixture
  const main = git(root, 'rev-parse', '--abbrev-ref', 'HEAD').trim()
  const fixture = git(root, 'rev-parse', 'HEAD').trim()
  git(root, 'switch', '--quiet', '-c', 'feat')
  writeFileSync(join(root, 'NOTES.md'), 'From the branch.\n')
  git(root, 'add', 'NOTES.md')
  git(root, 'commit', '--quiet', '-m', 'Add notes')
  git(root, 'switch', '--quiet', main)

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
  const row = (subject: string) => graph.getByRole('button', { name: new RegExp(subject) })
  await expect(row('Add notes')).toBeVisible()

  // Create Branch… asks the page for a name; the branch is made where it was right-clicked.
  await chooseFromMenu(session.app, 'Create Branch…', () =>
    row('fixture').click({ button: 'right' }),
  )
  const dialog = graph.getByRole('dialog', { name: 'Create Branch' })
  await dialog.getByLabel('Name').fill('from-fixture')
  await dialog.getByRole('switch', { name: 'Check out the new branch' }).click()
  await dialog.getByRole('button', { name: 'Create Branch' }).click()
  await expect.poll(() => git(root, 'branch', '--list', 'from-fixture').trim()).not.toBe('')
  expect(git(root, 'rev-parse', 'from-fixture').trim()).toBe(fixture)
  expect(git(root, 'branch', '--show-current').trim()).toBe(main)
  await expect(row('fixture').getByTitle('Branch from-fixture')).toBeVisible()

  // Merge, from the branch's label: asked first, with the merge commit ticked.
  await answerDialogs(session.app, [{ response: 0, checkboxChecked: true }])
  await chooseFromMenu(session.app, `Merge into ${main}…`, () =>
    row('Add notes').getByTitle('Branch feat').click({ button: 'right' }),
  )
  await expect(row(`Merge branch 'feat'`)).toBeVisible({ timeout: 15_000 })
  expect(await asked(session.app)).toEqual([`Merge feat into ${main}?`])
  await shot(graph, 'git-graph-merged')

  // Cancelled, a reset does nothing; Mixed moves the branch and keeps the files' changes.
  const merged = git(root, 'rev-parse', 'HEAD').trim()
  await answerDialogs(session.app, [{ response: 3 }])
  await chooseFromMenu(session.app, `Reset ${main} to This Commit…`, () =>
    row('fixture').click({ button: 'right' }),
  )
  await expect.poll(() => asked(session.app)).toHaveLength(1)
  expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(merged)
  await answerDialogs(session.app, [{ response: 1 }])
  await chooseFromMenu(session.app, `Reset ${main} to This Commit…`, () =>
    row('fixture').click({ button: 'right' }),
  )
  await expect.poll(() => git(root, 'rev-parse', 'HEAD').trim()).toBe(fixture)
  expect(git(root, 'status', '--porcelain', '--untracked-files=all')).toContain('NOTES.md')
  await expect(row('Uncommitted Changes')).toBeVisible({ timeout: 15_000 })
})
