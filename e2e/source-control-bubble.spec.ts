import type { Page } from '@playwright/test'
import { BUBBLE_SPREAD, BUBBLE_STEP, CARD_PEEK } from '../src/main/floating-stack'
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

/** Runs in main: where source control's and the chat's views are in the window, and its size. */
function scmBounds({ BrowserWindow, WebContentsView }: typeof import('electron')) {
  const views = BrowserWindow.getAllWindows()
    .flatMap((win) => win.contentView.children)
    .filter((view) => view instanceof WebContentsView)
  const at = (page: string) =>
    views.find((view) => view.webContents.getURL().endsWith(page))?.getBounds()
  const view = at('/source-control.html')
  if (!view) throw new Error('The source control view is missing')
  const [width, height] = BrowserWindow.getAllWindows()[0]?.getContentSize() ?? [0, 0]
  return { view, chat: at('/chat.html') ?? null, window: { width, height } }
}

interface Sampling {
  guiChatYs?: number[]
  guiChatTimer?: ReturnType<typeof setInterval>
}

/** Runs in main: notes the chat view's top every few milliseconds, until `stopSampling`. */
function sampleChatY({ BrowserWindow, WebContentsView }: typeof import('electron')) {
  const store = globalThis as Sampling
  const view = BrowserWindow.getAllWindows()
    .flatMap((win) => win.contentView.children)
    .find(
      (each) => each instanceof WebContentsView && each.webContents.getURL().endsWith('/chat.html'),
    )
  store.guiChatYs = []
  store.guiChatTimer = setInterval(() => store.guiChatYs?.push(view?.getBounds().y ?? -1), 4)
}

/** Runs in main: what `sampleChatY` saw. */
function stopSampling() {
  const store = globalThis as Sampling
  clearInterval(store.guiChatTimer)
  return store.guiChatYs ?? []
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
  // Landed: a press while it's still flying catches it rather than opening it. A spring's last
  // frames move it less than a pixel, and a busy machine spaces them out: still for a while.
  await expect
    .poll(async () => {
      const at = [(await session.app.evaluate(scmBounds)).view]
      for (let check = 0; check < 3; check++) {
        await sleep(150)
        at.push((await session.app.evaluate(scmBounds)).view)
      }
      return at.every((each) => each.x === at[0]?.x && each.y === at[0]?.y)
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

// Floating panels in the same corner stack: the one behind shows its header above the one in
// front, and pressing it brings it to the front. Shrunk to bubbles, they stack too, and the
// pointer over one moves the others aside.
test('floating panels in one corner stack, and so do their bubbles', async ({ launch }) => {
  const corner = { x: 'right', y: 'top' }
  const session = await launch({
    fixture: 'vite',
    prefs: { chatSidebar: false, chatCorner: corner, scmSidebar: false, scmCorner: corner },
  })
  await session.waitForPreview()
  const panel = await openPanel(session)
  const bounds = async () => {
    const { view, chat } = await session.app.evaluate(scmBounds)
    if (!chat) throw new Error('The chat view is missing')
    return { scm: view, chat }
  }

  // Opened last, source control is in front: in a top corner, it steps down below the chat's top.
  const scmInFront = async () => {
    const { chat, scm } = await bounds()
    return scm.y - chat.y
  }
  await expect.poll(scmInFront).toBe(CARD_PEEK)
  const before = await bounds()
  expect(before.chat.x + before.chat.width).toBe(before.scm.x + before.scm.width)

  // Pressed, the chat comes to the front and source control goes behind, moving there rather
  // than jumping: its place is read on every frame meanwhile.
  await session.app.evaluate(sampleChatY)
  await session.chat.getByRole('textbox').first().click()
  await expect
    .poll(async () => {
      const { chat, scm } = await bounds()
      return chat.y - scm.y
    })
    .toBe(CARD_PEEK)
  const path = await session.app.evaluate(stopSampling)
  const from = before.chat.y
  const to = (await bounds()).chat.y
  expect(path.some((y) => y !== from && y !== to)).toBe(true)
  await session.shot('stack-chat-front')

  // Its header pressed, source control comes back to the front.
  await panel.getByRole('heading', { name: 'Source Control' }).click()
  await expect.poll(scmInFront).toBe(CARD_PEEK)
  await session.shot('stack-scm-front')

  // Behind the chat, ⌥⌘B brings it to the front rather than hiding it.
  await session.chat.getByRole('textbox').first().click()
  await expect.poll(scmInFront).toBe(-CARD_PEEK)
  await session.chrome.evaluate(() => window.gui.toggleSourceControl())
  await expect.poll(scmInFront).toBe(CARD_PEEK)

  // Both shrink to bubbles in the corner, one beside the other.
  await (await session.previewPage()).mouse.click(400, 300)
  const scmBubble = panel.getByRole('button', { name: 'Show source control' })
  const chatBubble = session.chat.getByRole('button', { name: 'Show chat' })
  await expect(scmBubble).toBeVisible()
  await expect(chatBubble).toBeVisible()
  await expect
    .poll(async () => {
      const { chat, scm } = await bounds()
      return chat.width < 120 && scm.width < 120 && chat.x === scm.x ? Math.abs(chat.y - scm.y) : -1
    })
    .toBe(BUBBLE_STEP)
  await session.shot('stack-bubbles')

  // The pointer over the one behind (source control's was in front, so the chat's is behind):
  // the one in front moves aside.
  await chatBubble.hover()
  await expect
    .poll(async () => {
      const { chat, scm } = await bounds()
      return Math.abs(chat.y - scm.y)
    })
    .toBe(BUBBLE_STEP + BUBBLE_SPREAD)
  await session.shot('stack-bubbles-hover')

  // Clicked once, the bubble behind opens its panel, in front.
  await chatBubble.click()
  await expect
    .poll(async () => {
      const { chat, scm } = await bounds()
      return chat.width > 200 && scm.width < 120
    })
    .toBe(true)
})

// The chat undocked into a corner where source control floats: it changes shape into its place
// in the stack, rather than into the corner and then jumping above source control.
test('the chat undocked into a corner with a floating panel takes its place in the stack', async ({
  launch,
}) => {
  const corner = { x: 'right', y: 'bottom' }
  const session = await launch({
    fixture: 'vite',
    prefs: { chatSidebar: true, chatCorner: corner, scmSidebar: false, scmCorner: corner },
  })
  await session.waitForPreview()
  await openPanel(session)
  await session.app.evaluate(sampleChatY)
  await session.chat.evaluate(() => window.gui.toggleDock())
  await expect
    .poll(async () => {
      const { view, chat, window: win } = await session.app.evaluate(scmBounds)
      if (!chat || chat.width > win.width / 2) return null
      return Math.abs(chat.y - view.y)
    })
    .toBe(CARD_PEEK)
  // At rest a while, so its last step is in the samples.
  await sleep(300)
  const ys = await session.app.evaluate(stopSampling)
  const steps = ys.slice(1).map((y, index) => y - (ys[index] as number))
  const last = steps.findLast((step) => step !== 0) ?? 0
  expect(Math.abs(last)).toBeLessThan(CARD_PEEK / 2)
})
