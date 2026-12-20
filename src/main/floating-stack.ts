import type { WebContentsView } from 'electron'
import { BUBBLE, FLOATING_HEADER, PANEL_MARGIN, PANEL_SHADOW_MARGIN } from '../shared/layout'
import type { ChatForm, PanelCorner, Rect } from '../shared/types'

/**
 * How far a panel behind another in its corner shows above it: its header, and the front panel's
 * view's shadow margin, which lies over it and would take its presses.
 */
export const CARD_PEEK = FLOATING_HEADER + PANEL_SHADOW_MARGIN
/**
 * Bubbles in a corner, each this far from the next, overlapping. The front bubble's view's shadow
 * margin lies over the next one and takes the pointer there, so this leaves 18px of it to reach;
 * hovering it pushes the others further aside.
 */
export const BUBBLE_STEP = 36
/** A hovered bubble's neighbors move this much further away from it. */
export const BUBBLE_SPREAD = 10

/** A floating panel or bubble at rest, as if it were alone in its corner. */
export interface StackEntry {
  form: ChatForm
  corner: PanelCorner
  rect: Rect
  /** Its place in the stack's order: the highest is in front. */
  z: number
  /** A bubble with the pointer over it */
  hovered: boolean
  /** A panel on its way into its bubble: the bubbles there needn't make room for it */
  leaving?: boolean
}

/**
 * Where each floating panel and bubble rests in `area` (in the entries' order), stacked with
 * whatever shares its corner. Panels lie one in front of the other, each behind showing its
 * header above the next: in a top corner the backmost keeps the corner and the ones in front step
 * down, in a bottom corner the front one keeps it and the ones behind step up; one that would
 * leave the canvas is cut short. Bubbles stack away from the corner, overlapping, the front one
 * in it, beside any panels there (in the corner, with no room beside them).
 */
export function stackPlacements(area: Rect, entries: StackEntry[]): Rect[] {
  const placed = entries.map((entry) => entry.rect)
  const corners = new Map<string, number[]>()
  entries.forEach((entry, index) => {
    const key = `${entry.corner.x} ${entry.corner.y}`
    corners.set(key, [...(corners.get(key) ?? []), index])
  })
  const top = area.y + PANEL_MARGIN
  const bottom = area.y + area.height - PANEL_MARGIN
  for (const indices of corners.values()) {
    const { corner } = entries[indices[0] as number] as StackEntry
    const byZ = (form: ChatForm) =>
      indices
        .filter((index) => entries[index]?.form === form)
        .sort((a, b) => (entries[a] as StackEntry).z - (entries[b] as StackEntry).z)
    const cards = byZ('panel')
    const front = cards.length ? (placed[cards.at(-1) as number] as Rect) : null
    if (front) {
      // In a bottom corner, the front one starts low enough for the headers above it.
      const frontBottom = front.y + front.height
      const frontTop = Math.max(front.y, top + CARD_PEEK * (cards.length - 1))
      cards.forEach((index, order) => {
        const { width, height } = placed[index] as Rect
        const depth = cards.length - 1 - order
        const x = corner.x === 'left' ? front.x : front.x + front.width - width
        if (corner.y === 'top') {
          const y = front.y + CARD_PEEK * order
          placed[index] = { x, y, width, height: Math.max(0, Math.min(height, bottom - y)) }
          return
        }
        // Behind, a taller one ends with the front one rather than below it.
        const stepped = frontTop - CARD_PEEK * depth
        const y = depth === 0 ? frontTop : Math.max(top, Math.min(stepped, frontBottom - height))
        placed[index] = { x, y, width, height: Math.max(0, Math.min(height, frontBottom - y)) }
      })
    }
    const bubbles = byZ('bubble')
    const corneredIndex = bubbles.at(-1)
    if (corneredIndex === undefined) continue
    const cornered = placed[corneredIndex] as Rect
    const beside = cards
      .filter((index) => !entries[index]?.leaving)
      .map((index) => placed[index] as Rect)
    const besideX = !beside.length
      ? cornered.x
      : corner.x === 'left'
        ? Math.max(...beside.map((rect) => rect.x + rect.width)) + PANEL_MARGIN
        : Math.min(...beside.map((rect) => rect.x)) - PANEL_MARGIN - BUBBLE.width
    const fits =
      besideX >= area.x + PANEL_MARGIN &&
      besideX + BUBBLE.width <= area.x + area.width - PANEL_MARGIN
    const x = fits ? besideX : cornered.x
    const hoveredAt = bubbles.findIndex((index) => entries[index]?.hovered)
    const hovered = hoveredAt === -1 ? null : bubbles.length - 1 - hoveredAt
    bubbles.forEach((index, order) => {
      const depth = bubbles.length - 1 - order
      const spread =
        hovered === null || depth === hovered ? 0 : depth < hovered ? -BUBBLE_SPREAD : BUBBLE_SPREAD
      const away = BUBBLE_STEP * depth + spread
      const y = corner.y === 'top' ? cornered.y + away : cornered.y - away
      placed[index] = { ...(placed[index] as Rect), x, y }
    })
  }
  return placed
}

type Entry = Omit<StackEntry, 'z' | 'hovered'>

/** A floating panel that stacks with the others in its corner. */
export interface Stackable {
  readonly view: WebContentsView
  /**
   * What it's drawn as, its corner, and where it rests there as if alone; null while it's not in
   * a stack: hidden, docked, dragged, or docking.
   */
  stackEntry(): Entry | null
  /** Its place in its stack has changed: it lays itself out again (and `moved` says so). */
  restack(): void
}

/**
 * The tab's floating panels, stacked where they share a corner, in the order they were last
 * raised. Each places itself at rest through `place`, and asks `moved` as it's laid out there
 * whether to fly there instead; whenever the stack changes (one comes, goes, changes form or
 * size, or is raised), `settle` lays out again the others whose place that changed.
 */
export class FloatingStack {
  private hovered: Stackable | null = null
  private order: Stackable[] = []
  /** Where each was last laid out at rest: its offset in its stack from where it'd rest alone */
  private rested = new Map<Stackable, string>()
  /** The canvas's height they rested in */
  private restedHeight = 0
  /** The bubbles last put over the panels, back to front */
  private lifted: Stackable[] = []

  constructor(
    /** Back to front, at first */
    private readonly members: () => Stackable[],
    /** The canvas the panels float in */
    private readonly area: () => Rect,
    /** Puts a view on top of the window's views, if it's there */
    private readonly attach: (view: WebContentsView) => void,
  ) {}

  /** Where `member`, drawn as `form`, rests in its stack, given where it would rest alone. */
  place(member: Stackable, form: ChatForm, rect: Rect): Rect {
    const own = member.stackEntry()
    if (!own) return rect
    const { entries, members } = this.entries((each) =>
      each === member ? { ...own, form, rect } : each.stackEntry(),
    )
    return stackPlacements(this.area(), entries)[members.indexOf(member)] ?? rect
  }

  /** Pressed or given the keyboard: in front of the others. True if it wasn't already. */
  raise(member: Stackable) {
    const ordered = this.ordered()
    const raised = ordered.at(-1) !== member
    if (raised) this.order = [...ordered.filter((each) => each !== member), member]
    this.attach(member.view)
    this.lift()
    return raised
  }

  /** The views back in the window (the tab shown again): in the order they were raised. */
  restore() {
    for (const each of this.ordered()) if (!this.bubbles().includes(each)) this.attach(each.view)
    this.lift()
  }

  /** A panel in front of `member`'s, in its corner, covers it. */
  covered(member: Stackable) {
    const { entries, members } = this.entries((each) => each.stackEntry())
    const own = entries[members.indexOf(member)]
    return entries.some(
      (each) =>
        own?.form === 'panel' &&
        each.form === 'panel' &&
        each.z > own.z &&
        each.corner.x === own.corner.x &&
        each.corner.y === own.corner.y,
    )
  }

  /**
   * The tab hidden: no bubble is under the pointer, and the panels come back where they rest
   * then, without flying there.
   */
  hide() {
    this.hovered = null
    this.rested.clear()
  }

  /**
   * `member` is laid out, `resting` where it rests: true if that's moved in its stack since it
   * last rested (its own size or form changed, or the others did), so it flies there from where
   * it's drawn. Not resting (flying, held, changing shape), it lands where it rests then.
   */
  moved(member: Stackable, resting: boolean) {
    this.followCanvas()
    const now = resting ? this.offsets().get(member) : undefined
    const was = this.rested.get(member)
    if (now === undefined) this.rested.delete(member)
    else this.rested.set(member, now)
    return now !== undefined && was !== undefined && now !== was
  }

  /** The pointer is over `member`'s bubble, or has left it: those beside it make room. */
  hover(member: Stackable, hovered: boolean) {
    if (hovered) this.hovered = member
    else if (this.hovered === member) this.hovered = null
    else return
    this.settle()
  }

  /**
   * One of them, or the tab, has been laid out: any whose place in its stack moved since it last
   * rested is laid out again.
   */
  settle() {
    if (this.hovered && this.hovered.stackEntry()?.form !== 'bubble') this.hovered = null
    const bubbles = this.bubbles()
    // One became a bubble: it goes over the panels.
    if (bubbles.length !== this.lifted.length || bubbles.some((b, i) => b !== this.lifted[i]))
      this.lift()
    this.followCanvas()
    const offsets = this.offsets()
    for (const each of this.members()) {
      const now = offsets.get(each)
      const was = this.rested.get(each)
      if (now === undefined) this.rested.delete(each)
      else if (was !== undefined && now !== was) each.restack()
    }
  }

  /**
   * Each one in a stack: how far it rests from where it would alone, by its corner (where it
   * moves with the window, and grows or shrinks from, either way).
   */
  private offsets() {
    const { entries, members } = this.entries((each) => each.stackEntry())
    const placed = stackPlacements(this.area(), entries)
    const offsets = new Map<Stackable, string>()
    members.forEach((each, index) => {
      const { corner, rect } = entries[index] as StackEntry
      const at = placed[index] as Rect
      const dx = corner.x === 'left' ? at.x - rect.x : at.x + at.width - rect.x - rect.width
      const dy = corner.y === 'top' ? at.y - rect.y : at.y + at.height - rect.y - rect.height
      offsets.set(each, `${dx} ${dy} ${at.width - rect.width} ${at.height - rect.height}`)
    })
    return offsets
  }

  /**
   * The canvas taller or shorter (the window, a drawer): panels cut short by it, or pushed down
   * from its top, follow it rather than fly.
   */
  private followCanvas() {
    const { height } = this.area()
    if (height === this.restedHeight) return
    this.restedHeight = height
    this.rested.clear()
  }

  private bubbles() {
    return this.ordered().filter((each) => each.stackEntry()?.form === 'bubble')
  }

  /** Bubbles over the panels: one with no room beside them is in their corner, over them. */
  private lift() {
    this.lifted = this.bubbles()
    for (const each of this.lifted) this.attach(each.view)
  }

  private ordered() {
    const members = this.members()
    const kept = this.order.filter((each) => members.includes(each))
    return [...kept, ...members.filter((each) => !kept.includes(each))]
  }

  private entries(entryOf: (member: Stackable) => Entry | null) {
    const order = this.ordered()
    const entries: StackEntry[] = []
    const members: Stackable[] = []
    for (const each of this.members()) {
      const entry = entryOf(each)
      if (!entry) continue
      entries.push({ ...entry, z: order.indexOf(each), hovered: each === this.hovered })
      members.push(each)
    }
    return { entries, members }
  }
}
