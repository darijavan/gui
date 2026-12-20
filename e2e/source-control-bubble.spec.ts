import type { Page } from '@playwright/test'
import { sleep, waitFor } from './helpers/env'
import type { GuiSession } from './helpers/session'
import { expect, test } from './helpers/test'

async function openPanel(session: GuiSession): Promise<Page> {
  await session.chrome.evaluate(() => window.gui.toggleSourceControl())
  return waitFor(
    () =>
      session.app
        .context()
        .pages()
        .find((page) => page.url().endsWith('/source-control.html')),
    'the source control panel',
  )
}

/** Runs in main: where the source control view is in the window. */
function scmBounds({ BrowserWindow, WebContentsView }: typeof import('electron')) {
  const view = BrowserWindow.getAllWindows()
    .flatMap((win) => win.contentView.children)
    .find(
      (each): each is InstanceType<typeof WebContentsView> =>
        each instanceof WebContentsView &&
        each.webContents.getURL().endsWith('/source-control.html'),
    )
  if (!view) throw new Error('The source control view is missing')
  const [width, height] = BrowserWindow.getAllWindows()[0]?.getContentSize() ?? [0, 0]
  return { view: view.getBounds(), window: { width, height } }
}

/**
 * Presses the bubble and drags it toward `target` (window content coordinates) in steps, each
 * in the view's own coordinates as it follows; held there, not let go.
 */
async function dragBubbleToward(
  session: GuiSession,
  panel: Page,
  target: { x: number; y: number },
) {
  const center = (await panel.evaluate(() => innerWidth)) / 2
  await panel.mouse.move(center, center)
  await panel.mouse.down()
  for (let step = 1; step <= 6; step++) {
    const { view } = await session.app.evaluate(scmBounds)
    const to = {
      x: view.x + center + ((target.x - view.x - center) * step) / 6,
      y: view.y + center + ((target.y - view.y - center) * step) / 6,
    }
    await panel.mouse.move(to.x - view.x, to.y - view.y, { steps: 2 })
  }
}

async function tuck(session: GuiSession, panel: Page) {
  await (await session.previewPage()).mouse.click(400, 300)
  await expect(panel.getByRole('button', { name: 'Show source control' })).toBeVisible()
  await expect.poll(() => panel.evaluate(() => innerWidth)).toBeLessThan(120)
}

// Floating, source control gets out of the way as the floating chat does: a press in the page
// shrinks it to a round button at its corner, and the button brings the panel back as it was.
test('the floating source control shrinks to a button when the user presses in the page', async ({
  launch,
}) => {
  const session = await launch({
    fixture: 'vite',
    prefs: { chatSidebar: false, scmSidebar: false, scmCorner: { x: 'left', y: 'top' } },
  })
  await session.waitForPreview()
  const panel = await openPanel(session)
  const heading = panel.getByRole('heading', { name: 'Source Control' })
  await expect(heading).toBeVisible()
  const message = panel.getByRole('textbox', { name: 'Commit message' })
  await message.fill('Half a thought')

  const preview = await session.previewPage()
  await preview.mouse.click(400, 300)
  const bubble = panel.getByRole('button', { name: 'Show source control' })
  await expect(bubble).toBeVisible()
  // Main shrinks the view to the button once the panel has gone into it.
  await expect.poll(() => panel.evaluate(() => innerWidth)).toBeLessThan(120)

  await bubble.click()
  await expect(heading).toBeVisible()
  await expect(bubble).toBeHidden()
  await expect.poll(() => panel.evaluate(() => innerWidth)).toBeGreaterThan(200)
  // Nothing in it was lost on the way, and the keyboard is back in the commit message.
  await expect(message).toHaveValue('Half a thought')
  await expect(message).toBeFocused()

  // Docked as the sidebar, it stays put.
  await panel.getByRole('button', { name: 'Show as sidebar' }).click()
  const docked = async () => {
    const { view, window } = await session.app.evaluate(scmBounds)
    return view.y === 0 && view.height === window.height && view.width > 200
  }
  await expect.poll(docked).toBe(true)
  await preview.mouse.click(400, 300)
  await expect(heading).toBeVisible()
  // Long enough for a tuck's morph to have shrunk the view.
  await sleep(1500)
  expect(await docked()).toBe(true)
})

// The bubble moves as the chat's does: dragged, it follows the pointer and lands in the corner
// it's let go toward, without opening; the panel then opens from that corner.
test('the source control bubble drags to another corner', async ({ launch }) => {
  const session = await launch({
    fixture: 'vite',
    prefs: { chatSidebar: false, scmSidebar: false, scmCorner: { x: 'left', y: 'top' } },
  })
  await session.waitForPreview()
  const panel = await openPanel(session)
  await tuck(session, panel)
  const bubble = panel.getByRole('button', { name: 'Show source control' })

  // Into the bottom right, as far as the window's edge: let go there, it doesn't dock.
  const { window } = await session.app.evaluate(scmBounds)
  await dragBubbleToward(session, panel, { x: window.width - 10, y: window.height - 150 })
  await panel.mouse.up()
  // Still the bubble, come to rest in the bottom right corner.
  await expect
    .poll(async () => {
      const { view } = await session.app.evaluate(scmBounds)
      return view.x > window.width / 2 && view.y > window.height / 2 && view.width < 120
    })
    .toBe(true)
  await expect(bubble).toBeVisible()
  // Landed: a press while it's still flying catches it rather than opening it.
  await expect
    .poll(async () => {
      const before = (await session.app.evaluate(scmBounds)).view
      await sleep(150)
      const after = (await session.app.evaluate(scmBounds)).view
      return before.x === after.x && before.y === after.y
    })
    .toBe(true)

  await bubble.click()
  await expect(panel.getByRole('heading', { name: 'Source Control' })).toBeVisible()
  await expect
    .poll(async () => {
      const { view } = await session.app.evaluate(scmBounds)
      return view.width > 200 && view.x + view.width > window.width - 40
    })
    .toBe(true)
})

// A drag cut short (here by focus mode) leaves the bubble in a corner, not where it was let go.
test('a bubble drag cut short leaves the bubble in a corner', async ({ launch }) => {
  const session = await launch({
    fixture: 'vite',
    prefs: { chatSidebar: false, scmSidebar: false, scmCorner: { x: 'left', y: 'top' } },
  })
  await session.waitForPreview()
  const panel = await openPanel(session)
  await tuck(session, panel)
  const { window: win } = await session.app.evaluate(scmBounds)
  await dragBubbleToward(session, panel, { x: win.width / 2, y: win.height / 2 })
  await session.chrome.evaluate(() => window.gui.setFocusMode(true))
  await panel.mouse.up()
  await session.chrome.evaluate(() => window.gui.setFocusMode(false))
  await expect
    .poll(async () => {
      const { view } = await session.app.evaluate(scmBounds)
      const sideways = Math.min(view.x, win.width - view.x - view.width)
      const upDown = Math.min(view.y - 60, win.height - view.y - view.height)
      return view.width < 120 && sideways < 30 && upDown < 60
    })
    .toBe(true)
})
