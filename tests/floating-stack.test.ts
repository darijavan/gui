import { expect, test } from 'bun:test'
import {
  BUBBLE_SPREAD,
  BUBBLE_STEP,
  CARD_PEEK,
  FloatingStack,
  type Stackable,
  type StackEntry,
  stackPlacements,
} from '../src/main/floating-stack'
import { BUBBLE, PANEL_MARGIN } from '../src/shared/layout'
import type { PanelCorner, Rect } from '../src/shared/types'

/** A canvas big enough that nothing here is clamped to it */
const AREA: Rect = { x: 0, y: 0, width: 2000, height: 2000 }
const TOP_RIGHT: PanelCorner = { x: 'right', y: 'top' }
const BOTTOM_LEFT: PanelCorner = { x: 'left', y: 'bottom' }
const BOTTOM_RIGHT: PanelCorner = { x: 'right', y: 'bottom' }

const card = (corner: PanelCorner, rect: Rect, z: number): StackEntry => ({
  form: 'panel',
  corner,
  rect,
  z,
  hovered: false,
})
const bubble = (corner: PanelCorner, rect: Rect, z: number, hovered = false): StackEntry => ({
  form: 'bubble',
  corner,
  rect,
  z,
  hovered,
})

test('a panel alone in its corner stays where it is', () => {
  const rect = { x: 600, y: 60, width: 320, height: 500 }
  expect(stackPlacements(AREA, [card(TOP_RIGHT, rect, 0)])).toEqual([rect])
})

test('panels in different corners stay where they are', () => {
  const a = { x: 600, y: 60, width: 320, height: 500 }
  const b = { x: 12, y: 300, width: 320, height: 400 }
  expect(stackPlacements(AREA, [card(TOP_RIGHT, a, 0), card(BOTTOM_LEFT, b, 1)])).toEqual([a, b])
})

test('in a top corner the back panel keeps the corner and the front one moves down to show its header', () => {
  // The chat (wider) is in front; source control behind, lined up on the right.
  const scm = { x: 600, y: 60, width: 320, height: 500 }
  const chat = { x: 540, y: 60, width: 380, height: 600 }
  const [back, front] = stackPlacements(AREA, [card(TOP_RIGHT, scm, 0), card(TOP_RIGHT, chat, 1)])
  expect(back).toEqual(scm)
  expect(front).toEqual({ ...chat, y: 60 + CARD_PEEK })
})

test('in a bottom corner the front panel keeps the corner and the back one rises to show its header', () => {
  const front = { x: 12, y: 300, width: 380, height: 400 }
  const back = { x: 12, y: 400, width: 320, height: 300 }
  const [placedBack, placedFront] = stackPlacements(AREA, [
    card(BOTTOM_LEFT, back, 0),
    card(BOTTOM_LEFT, front, 1),
  ])
  expect(placedFront).toEqual(front)
  expect(placedBack).toEqual({ ...back, y: 300 - CARD_PEEK })
})

test('the order is the views’ order: the highest is in front', () => {
  const a = { x: 12, y: 300, width: 320, height: 400 }
  const b = { x: 12, y: 300, width: 320, height: 400 }
  const [placedA, placedB] = stackPlacements(AREA, [
    card(BOTTOM_LEFT, a, 5),
    card(BOTTOM_LEFT, b, 2),
  ])
  expect(placedA).toEqual(a)
  expect(placedB).toEqual({ ...b, y: 300 - CARD_PEEK })
})

test('three panels each show their header above the next', () => {
  const rect = { x: 12, y: 300, width: 320, height: 400 }
  const placed = stackPlacements(AREA, [
    card(BOTTOM_LEFT, rect, 0),
    card(BOTTOM_LEFT, rect, 1),
    card(BOTTOM_LEFT, rect, 2),
  ])
  expect(placed.map((each) => each.y)).toEqual([300 - 2 * CARD_PEEK, 300 - CARD_PEEK, 300])
})

test('a back panel taller than the front one never reaches below it', () => {
  const front = { x: 12, y: 500, width: 320, height: 200 }
  const back = { x: 12, y: 200, width: 320, height: 500 }
  const [placedBack] = stackPlacements(AREA, [
    card(BOTTOM_LEFT, back, 0),
    card(BOTTOM_LEFT, front, 1),
  ])
  expect(placedBack.y + placedBack.height).toBeLessThanOrEqual(front.y + front.height)
  expect(placedBack.y).toBeLessThanOrEqual(front.y - CARD_PEEK)
})

test('bubbles in a corner stack away from it, the front one in the corner', () => {
  const rest = { x: 876, y: 656, ...BUBBLE }
  const [back, front] = stackPlacements(AREA, [
    bubble(BOTTOM_RIGHT, rest, 0),
    bubble(BOTTOM_RIGHT, rest, 1),
  ])
  expect(front).toEqual(rest)
  expect(back).toEqual({ ...rest, y: 656 - BUBBLE_STEP })
})

test('hovering a bubble pushes the ones on either side of it away', () => {
  const rest = { x: 876, y: 60, ...BUBBLE }
  const placed = stackPlacements(AREA, [
    bubble(TOP_RIGHT, rest, 0),
    bubble(TOP_RIGHT, rest, 1, true),
    bubble(TOP_RIGHT, rest, 2),
  ])
  expect(placed.map((each) => each.y)).toEqual([
    60 + 2 * BUBBLE_STEP + BUBBLE_SPREAD,
    60 + BUBBLE_STEP,
    60 - BUBBLE_SPREAD,
  ])
})

test('a bubble sits beside the panels in its corner', () => {
  const panel = { x: 600, y: 60, width: 320, height: 500 }
  const rest = { x: 876, y: 60, ...BUBBLE }
  const [placedPanel, placedBubble] = stackPlacements(AREA, [
    card(TOP_RIGHT, panel, 0),
    bubble(TOP_RIGHT, rest, 1),
  ])
  expect(placedPanel).toEqual(panel)
  expect(placedBubble).toEqual({ ...rest, x: 600 - PANEL_MARGIN - BUBBLE.width })
})

test('with no room beside the panels in its corner, a bubble stays in the corner', () => {
  const area = { x: 0, y: 0, width: 600, height: 800 }
  const panel = { x: 12, y: 12, width: 576, height: 500 }
  const rest = { x: 544, y: 12, ...BUBBLE }
  const [, placedBubble] = stackPlacements(area, [
    card(TOP_RIGHT, panel, 0),
    bubble(TOP_RIGHT, rest, 1),
  ])
  expect(placedBubble).toEqual(rest)
})

test('on a canvas too short for the stack, no panel’s height goes below nothing', () => {
  const area = { x: 0, y: 48, width: 1000, height: 60 }
  const rect = { x: 600, y: 60, width: 320, height: 36 }
  const placed = stackPlacements(area, [card(TOP_RIGHT, rect, 0), card(TOP_RIGHT, rect, 1)])
  expect(placed.every((each) => each.height >= 0)).toBe(true)
})

test('a panel stepped down in a top corner is cut short at the canvas’s bottom', () => {
  const area = { x: 0, y: 48, width: 1000, height: 652 }
  const tall = { x: 600, y: 60, width: 320, height: 628 }
  const [, front] = stackPlacements(area, [card(TOP_RIGHT, tall, 0), card(TOP_RIGHT, tall, 1)])
  expect(front?.y).toBe(60 + CARD_PEEK)
  expect((front?.y ?? 0) + (front?.height ?? 0)).toBe(area.y + area.height - PANEL_MARGIN)
})

test('in a bottom corner, the panels behind never rise past the canvas’s top: the front one is cut short', () => {
  const area = { x: 0, y: 48, width: 1000, height: 652 }
  const tall = { x: 12, y: 60, width: 320, height: 628 }
  const [back, front] = stackPlacements(area, [
    card(BOTTOM_LEFT, tall, 0),
    card(BOTTOM_LEFT, tall, 1),
  ])
  expect(back?.y).toBe(area.y + PANEL_MARGIN)
  expect(front?.y).toBe(area.y + PANEL_MARGIN + CARD_PEEK)
  expect((front?.y ?? 0) + (front?.height ?? 0)).toBe(60 + 628)
})

test('a panel on its way into its bubble doesn’t push the bubbles aside', () => {
  const panel = { x: 600, y: 60, width: 320, height: 500 }
  const rest = { x: 876, y: 60, ...BUBBLE }
  const [, placedBubble] = stackPlacements(AREA, [
    { ...card(TOP_RIGHT, panel, 1), leaving: true },
    bubble(TOP_RIGHT, rest, 0),
  ])
  expect(placedBubble).toEqual(rest)
})

/** A stand-in panel: where it rests alone, and how often it was asked to move. */
function member(corner: PanelCorner, rect: Rect, form: 'panel' | 'bubble' = 'panel') {
  const self = {
    view: {} as Stackable['view'],
    entry: { form, corner, rect } as {
      form: 'panel' | 'bubble'
      corner: PanelCorner
      rect: Rect
    } | null,
    restacks: 0,
    stackEntry: () => self.entry,
    restack: () => {
      self.restacks++
    },
  }
  return self
}

function stackOf(...members: ReturnType<typeof member>[]) {
  const attached: unknown[] = []
  const canvas = { area: AREA }
  const stack = new FloatingStack(
    () => members,
    () => canvas.area,
    (view) => attached.push(view),
  )
  return { stack, attached, canvas }
}

test('the stack moves its panels only when it changes, not when the window does', () => {
  const a = member(TOP_RIGHT, { x: 600, y: 60, width: 320, height: 500 })
  const b = member(TOP_RIGHT, { x: 600, y: 60, width: 320, height: 500 })
  const { stack } = stackOf(a, b)
  stack.moved(a, true)
  stack.moved(b, true)
  stack.settle()
  expect(a.restacks + b.restacks).toBe(0)
  // The window wider: both rest further right, the stack the same.
  a.entry = {
    ...(a.entry as NonNullable<typeof a.entry>),
    rect: { x: 800, y: 60, width: 320, height: 500 },
  }
  b.entry = {
    ...(b.entry as NonNullable<typeof b.entry>),
    rect: { x: 800, y: 60, width: 320, height: 500 },
  }
  stack.settle()
  expect(a.restacks + b.restacks).toBe(0)
  // The one behind hidden: the front one moves up into the corner, alone.
  a.entry = null
  stack.settle()
  expect(b.restacks).toBe(1)
  expect(a.restacks).toBe(0)
})

test('a panel whose own rest changes within its stack moves there from where it is', () => {
  // Behind in a bottom corner, the chat folds to its message box: it rises to show above the
  // front one instead of ending with it.
  const front = member(BOTTOM_RIGHT, { x: 600, y: 300, width: 320, height: 400 })
  const back = member(BOTTOM_RIGHT, { x: 520, y: 100, width: 400, height: 600 })
  const { stack } = stackOf(back, front)
  expect(stack.moved(back, true)).toBe(false)
  back.entry = {
    ...(back.entry as NonNullable<typeof back.entry>),
    rect: { x: 520, y: 600, width: 400, height: 100 },
  }
  expect(stack.moved(back, true)).toBe(true)
  expect(stack.moved(back, true)).toBe(false)
})

test('a panel not at rest (flying, held) lands in its stack without moving again', () => {
  const a = member(TOP_RIGHT, { x: 600, y: 60, width: 320, height: 500 })
  const b = member(TOP_RIGHT, { x: 600, y: 60, width: 320, height: 500 })
  const { stack } = stackOf(a, b)
  stack.moved(a, true)
  stack.moved(a, false)
  stack.raise(a)
  stack.settle()
  expect(a.restacks).toBe(0)
  expect(stack.moved(a, true)).toBe(false)
})

test('the tab hidden, its panels come back where they rest without moving', () => {
  const a = member(TOP_RIGHT, { x: 600, y: 60, width: 320, height: 500 })
  const b = member(TOP_RIGHT, { x: 600, y: 60, width: 320, height: 500 })
  const { stack } = stackOf(a, b)
  stack.moved(a, true)
  stack.moved(b, true)
  stack.hide()
  b.entry = null
  stack.settle()
  expect(a.restacks).toBe(0)
  expect(stack.moved(a, true)).toBe(false)
})

test('the panel raised last is in front, and stays so when its views come back', () => {
  const a = member(BOTTOM_LEFT, { x: 12, y: 300, width: 320, height: 400 })
  const b = member(BOTTOM_LEFT, { x: 12, y: 300, width: 320, height: 400 })
  const { stack, attached } = stackOf(a, b)
  // At first, the order given: b in front.
  expect(stack.place(a, 'panel', (a.entry as NonNullable<typeof a.entry>).rect).y).toBe(
    300 - CARD_PEEK,
  )
  stack.raise(a)
  expect(stack.place(a, 'panel', (a.entry as NonNullable<typeof a.entry>).rect).y).toBe(300)
  expect(stack.place(b, 'panel', (b.entry as NonNullable<typeof b.entry>).rect).y).toBe(
    300 - CARD_PEEK,
  )
  attached.length = 0
  stack.restore()
  expect(attached).toEqual([b.view, a.view])
})

test('a hover is forgotten once its bubble is a panel again', () => {
  const rest = { x: 876, y: 60, ...BUBBLE }
  const a = member(TOP_RIGHT, rest, 'bubble')
  const b = member(TOP_RIGHT, rest, 'bubble')
  const { stack } = stackOf(a, b)
  stack.hover(a, true)
  expect(stack.place(b, 'bubble', rest).y).toBe(60 - BUBBLE_SPREAD)
  a.entry = {
    ...(a.entry as NonNullable<typeof a.entry>),
    form: 'panel',
    rect: { x: 600, y: 60, width: 320, height: 500 },
  }
  stack.settle()
  a.entry = { ...(a.entry as NonNullable<typeof a.entry>), form: 'bubble', rect: rest }
  expect(stack.place(b, 'bubble', rest).y).toBe(60)
})

test('the window taller or shorter, panels cut short by it follow it without flying', () => {
  const a = member(TOP_RIGHT, { x: 600, y: 60, width: 320, height: 500 })
  const b = member(TOP_RIGHT, { x: 600, y: 60, width: 320, height: 500 })
  const { stack, canvas } = stackOf(a, b)
  const moves = [580, 570, 560].map((height) => {
    canvas.area = { x: 0, y: 48, width: 1000, height }
    stack.settle()
    return [stack.moved(a, true), stack.moved(b, true)]
  })
  expect(moves.flat()).toEqual([false, false, false, false, false, false])
  expect(a.restacks + b.restacks).toBe(0)
})

test('bubbles stay over the panels in their window, whichever was raised last', () => {
  const a = member(TOP_RIGHT, { x: 600, y: 60, width: 320, height: 500 })
  const b = member(TOP_RIGHT, { x: 876, y: 60, ...BUBBLE }, 'bubble')
  const { stack, attached } = stackOf(a, b)
  stack.raise(a)
  expect(attached.at(-1)).toBe(b.view)
  attached.length = 0
  stack.restore()
  expect(attached).toEqual([a.view, b.view])
})

test('a panel is covered only by a panel in front of it in its corner', () => {
  const a = member(TOP_RIGHT, { x: 600, y: 60, width: 320, height: 500 })
  const b = member(TOP_RIGHT, { x: 600, y: 60, width: 320, height: 500 })
  const { stack } = stackOf(a, b)
  expect(stack.covered(a)).toBe(true)
  expect(stack.covered(b)).toBe(false)
  b.entry = { ...(b.entry as NonNullable<typeof b.entry>), corner: BOTTOM_RIGHT }
  expect(stack.covered(a)).toBe(false)
})
