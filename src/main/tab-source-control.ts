import { dialog, Menu, type MenuItemConstructorOptions, WebContentsView } from 'electron'
import { ICON_THEMES, type IconThemeId } from '../shared/icon-theme'
import { Events } from '../shared/ipc'
import {
  BUBBLE,
  FLOATING_HEADER,
  PANEL_MARGIN,
  PANEL_SHADOW_MARGIN,
  TAB_ROW_HEIGHT,
  TOOLBAR_HEIGHT,
} from '../shared/layout'
import { SPRINGS, type SpringConfig } from '../shared/motion'
import { IS_MAC } from '../shared/platform'
import type { ScmPanelState, ScmState } from '../shared/source-control'
import type { ChatForm, ChatGrab, PanelCorner, PanelEdge, Point, Rect } from '../shared/types'
import {
  type Anchor,
  anchorArea,
  anchorFor,
  cornerPoint,
  insideShadow,
  landingCorner,
  MORPH_TIMEOUT_MS,
  maxFloatingSize,
  placeFloatingForm,
} from './chat-presentation'
import { dockTarget, existingDockTarget } from './dock-target'
import type { FloatingStack, Stackable } from './floating-stack'
import { openGitGraph } from './git-graph-window'
import { Flight, prefersReducedMotion } from './panel-flight'
import { type ChatSize, getPrefs, setPrefs } from './prefs'
import type { ProjectResources } from './project-resources'
import { guardAppContents, loadRenderer, PRELOAD } from './renderer'
import { getShellEnv } from './shell-env'
import { SourceControl } from './source-control'
import { clamp } from './tab-helpers'
import type { TabHost, TabState } from './tab-host'
import { askToTrust, promptName } from './trust'

/** The sidebar's narrowest, and its widest as a share of the window */
const MIN_WIDTH = 240
const MAX_SHARE = 0.5
/** How often git is read while the panel is in sight in the focused window */
const POLL_MS = 3000
/** The floating panel's smallest */
const FLOAT_MIN = { width: 260, height: 300 }
/** Let go faster than this (px/s), it's thrown: a livelier spring to its corner */
const THROW_SPEED = 500
const MAX_THROW_SPEED = 8000
/** Pressed on the sidebar's header and pulled this far, it comes off; any less is a click. */
const PULL_SLOP = 10
/** Let go with the pointer this close to the window's edge, the panel docks there. */
const DOCK_ZONE = 56
/** Once the target shows, it stays until the pointer is this much further from the edge. */
const DOCK_ZONE_HOLD = 24
/** A press that catches the flying bubble isn't also the click that opens it. */
const CATCH_CLICK_MS = 500

/** What the source control panel needs from its tab. */
export interface SourceControlOwner {
  readonly id: string
  host: TabHost
  readonly resources: ProjectResources
  readonly disposed: boolean
  readonly state: TabState
  /** The window's floating panels, stacked where they share a corner */
  readonly stack: FloatingStack
  patch(patch: Partial<TabState>): void
  layout(): void
  /** The chat's sidebar, while it shows: its edge and width */
  chatSidebar(): { side: DockSide; width: number } | null
  /** Shared, the sidebar's width is the chat's: resizing it resizes the chat's */
  resizeChat(edge: PanelEdge, dx: number, dy: number): void
  endResizeChat(): void
}

type DockSide = 'left' | 'right'

/**
 * The source control panel: its own page in a view of its own, like the chat's: docked at
 * either edge of the window, or floating. Docked at the chat sidebar's edge, the two share
 * that sidebar as tabs, one in front. It shows the project's git repository (main's
 * SourceControl, one per opening) and reads it again every few seconds while it's in sight.
 */
export class SourceControlPanel implements Stackable {
  readonly view: WebContentsView
  private width = getPrefs().scmSidebarWidth
  private resizing: 'docked' | 'floating' | 'chat' | null = null
  /** The window's sidebar; otherwise it floats over the canvas, like the chat's panel */
  private docked = getPrefs().scmSidebar
  /** Floating, where it sits: by one of its corners, from the canvas's same corner */
  private anchor: Anchor = { ...getPrefs().scmCorner, dx: PANEL_MARGIN, dy: PANEL_MARGIN }
  private size: ChatSize = getPrefs().scmSize
  /** Thrown, its anchored corner on its way to rest */
  private flight: Flight | null = null
  /**
   * The pointer has the floating panel: where it is, and where the anchored corner is from it;
   * `moved`, it has followed the pointer, and `bubble`, it's the bubble being dragged.
   */
  private dragging: { pointer: Point; grab: Point; moved: boolean; bubble: boolean } | null = null
  /** When a press last caught the bubble in flight, whose click doesn't open it */
  private caughtAt = 0
  /** Pressed on the sidebar's header, where, and where the pointer is: not yet pulled off */
  private pull: { from: Point; pointer: Point } | null = null
  /** Let go now, it docks at this edge: the target shows there */
  private dropping: DockSide | null = null
  /** Sharing the chat's sidebar, the tab in front */
  front: 'chat' | 'scm' = 'scm'
  /** Shared at the last layout: the tab of whichever joined the other comes to the front */
  private wasGrouped = false
  /** Source control is joining the chat's sidebar now (shown, or docked there) */
  private joining = false
  /** Floating, shrunk to its bubble since the user pressed in the page, until it's clicked */
  private tucked = false
  /** The form the view is sized for: the panel's until the page says it has gone into the bubble */
  private viewForm: ChatForm = 'panel'
  private morphTimer: NodeJS.Timeout | null = null
  private poll: NodeJS.Timeout | null = null
  /** The opening whose SourceControl the page hears, and how to stop hearing it */
  private watching: { scm: SourceControl; off: () => void } | null = null
  private sent = ''

  constructor(private readonly tab: SourceControlOwner) {
    this.view = new WebContentsView({
      webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true },
    })
    this.view.setBackgroundColor('#00000000')
    this.view.setVisible(false)
    guardAppContents(this.view.webContents)
    // A reloaded page starts from what's sent next.
    this.view.webContents.on('did-start-loading', () => {
      this.sent = ''
    })
    loadRenderer(this.view.webContents, 'source-control').catch((error) =>
      console.error('[gui] failed to load source control', error),
    )
  }

  owns(wc: Electron.WebContents) {
    return wc === this.view.webContents
  }

  /** The panel shows: the tab has a local project (not a canvas or a remote preview). */
  get shown() {
    const { state } = this.tab
    return (
      state.scmVisible &&
      state.project !== null &&
      state.remote === null &&
      state.board === null &&
      !this.tab.host.focusMode
    )
  }

  /** Floating, it's its bubble: tucked away since the user pressed in the page. */
  private get bubbled() {
    return this.tucked && this.shown && !this.docked
  }

  /** The user pressed in the page: the floating panel shrinks to its bubble, as the chat's does. */
  pagePressed() {
    if (this.tucked || !this.shown || this.docked || this.dragging) return
    this.tucked = true
    this.tab.layout()
  }

  /**
   * Pressed while floating: in front of the panels stacked with it, flying there from where it's
   * drawn behind.
   */
  raise() {
    if (this.shown && !this.docked && this.tab.stack.raise(this)) this.layout()
  }

  /** The bubble clicked: the panel comes back, with the keyboard. */
  expand() {
    if (!this.tucked || Date.now() - this.caughtAt < CATCH_CLICK_MS) return
    this.tucked = false
    // It opens at its corner, not around a bubble still flying there.
    this.flight?.finish()
    this.tab.stack.raise(this)
    this.tab.layout()
    if (this.tab.host.isActive(this.tab)) this.view.webContents.focus()
  }

  /** The page's panel has gone into `form`: the view can shrink to it. */
  morphed(form: ChatForm) {
    if (form !== 'bubble' || !this.bubbled || this.viewForm === 'bubble') return
    this.settleForm('bubble')
    this.layout()
  }

  private settleForm(form: ChatForm) {
    this.viewForm = form
    if (this.morphTimer) clearTimeout(this.morphTimer)
    this.morphTimer = null
  }

  /** The window's edge it docks at. */
  side(): DockSide {
    return getPrefs().scmSidebarSide
  }

  /** Docked at the chat sidebar's edge while both show: they share it, as tabs. */
  get grouped() {
    return this.shown && this.docked && this.tab.chatSidebar()?.side === this.side()
  }

  /** In front of the chat in the sidebar they share. */
  get covers() {
    return this.grouped && this.front === 'scm'
  }

  /** The shared sidebar shows `which` tab, with the keyboard in it. */
  showTab(which: 'chat' | 'scm') {
    if (!this.grouped) return
    this.front = which
    this.tab.layout()
    if (which === 'scm' && this.tab.host.isActive(this.tab)) this.view.webContents.focus()
  }

  private dockedWidth() {
    const [contentWidth] = this.tab.host.win.getContentSize()
    return Math.round(clamp(this.width, MIN_WIDTH, Math.max(MIN_WIDTH, contentWidth * MAX_SHARE)))
  }

  /** This opening's SourceControl, made the first time the panel shows. */
  private source(): SourceControl | null {
    const { resources } = this.tab
    const root = this.tab.state.project?.root
    if (!root || !resources.active) return null
    if (!resources.sourceControl) {
      resources.sourceControl = new SourceControl(root, {
        env: getShellEnv,
        confirm: (options) => this.confirm(options),
      })
    }
    return resources.sourceControl
  }

  /**
   * ⌥⌘B and the toolbar's button: shows or hides the panel; behind the chat (in the sidebar they
   * share, or stacked in its corner), brings it to the front, with the keyboard.
   */
  toggle() {
    if (this.grouped && this.front === 'chat') return this.showTab('scm')
    if (this.shown && !this.docked && this.tab.stack.covered(this)) {
      this.raise()
      if (this.tab.host.isActive(this.tab)) this.view.webContents.focus()
      return
    }
    this.setVisible(!this.tab.state.scmVisible)
  }

  setVisible(visible: boolean) {
    if (visible && (!this.tab.state.project || this.tab.state.remote || this.tab.state.board))
      return
    this.tucked = false
    this.tab.patch({ scmVisible: visible })
    if (visible && !this.docked) this.tab.stack.raise(this)
    if (visible) this.joining = true
    this.tab.layout()
    if (visible) {
      void this.source()?.refresh()
      if (this.tab.host.isActive(this.tab)) this.view.webContents.focus()
    } else if (this.tab.host.win.isFocused()) this.tab.host.win.webContents.focus()
  }

  /** Places the view and tells the chrome how much room it takes; the active tab only. */
  layout() {
    const shown = this.shown
    const docked = shown && this.docked
    const side = this.side()
    const chat = this.tab.chatSidebar()
    const grouped = docked && chat?.side === side
    // Whichever just joined the other comes to the front.
    if (grouped && !this.wasGrouped) this.front = this.joining ? 'scm' : 'chat'
    this.wasGrouped = grouped
    this.joining = false
    // Shared, the chat's sidebar takes the room; source control lies over it in front.
    const width = docked && !grouped ? this.dockedWidth() : 0
    if (width !== this.tab.state.scmWidth || side !== this.tab.state.scmSide)
      this.tab.patch({ scmWidth: width, scmSide: side })
    this.watch(shown)
    if (this.tab.disposed || !this.tab.host.isActive(this.tab)) return
    if (!shown || docked) {
      // Hidden or docked under the pointer: nothing follows it now. A press on the sidebar's
      // header (`pull`) waits on.
      this.settleBubbleDrag()
      this.dragging = null
      if (this.dropping && !this.pull) this.showDrop(null)
      this.stopFlight()
    }
    const behind = grouped && this.front === 'chat'
    this.view.setVisible(shown && !behind && !this.tab.host.sheetShown)
    if (!shown) return
    // In front in the sidebar it shares with the chat, it's over the chat's view.
    if (grouped && !behind) this.tab.stack.raise(this)
    // Growing, the view is the panel's size at once; shrinking, once the panel has gone.
    const form: ChatForm = this.bubbled ? 'bubble' : 'panel'
    if (form === 'panel') this.settleForm('panel')
    else if (this.viewForm !== 'bubble' && !this.morphTimer)
      this.morphTimer = setTimeout(() => {
        this.morphTimer = null
        this.morphed('bubble')
      }, MORPH_TIMEOUT_MS)
    // Its place in its stack moved (its own form changed, or the others did): it flies there from
    // where it's drawn.
    if (this.tab.stack.moved(this, !docked && !this.flight && !this.dragging))
      return this.fly(insideShadow(this.view.getBounds()), { x: 0, y: 0 }, SPRINGS.default)
    const [contentWidth, contentHeight] = this.tab.host.win.getContentSize()
    const docks = grouped && chat ? chat.width : width
    this.view.setBounds(
      docked
        ? {
            x: side === 'left' ? 0 : contentWidth - docks,
            y: 0,
            width: docks,
            height: Math.max(0, contentHeight),
          }
        : this.floatingBounds(),
    )
    this.send()
    this.tab.stack.settle()
  }

  /** The sidebar floats, or the floating panel docks: its header's button. */
  toggleDock() {
    if (!this.shown) return
    if (this.docked) this.anchor = { ...getPrefs().scmCorner, dx: PANEL_MARGIN, dy: PANEL_MARGIN }
    this.setDocked(!this.docked)
  }

  private setDocked(docked: boolean, side?: DockSide) {
    this.docked = docked
    this.tucked = false
    if (docked) this.joining = true
    setPrefs(side ? { scmSidebar: docked, scmSidebarSide: side } : { scmSidebar: docked })
    if (!docked) this.tab.stack.raise(this)
    this.tab.layout()
  }

  /** The canvas the floating panel is anchored in: below the chrome, beside any sidebar */
  private anchorArea(contentWidth: number, contentHeight: number): Rect {
    return anchorArea(this.tab.host, contentWidth, contentHeight)
  }

  private floatingSize(contentWidth: number, area: Rect): ChatSize {
    const max = maxFloatingSize(contentWidth, area, FLOAT_MIN.height)
    return {
      width: Math.round(clamp(this.size.width, Math.min(FLOAT_MIN.width, max.width), max.width)),
      height: Math.round(
        clamp(this.size.height, Math.min(FLOAT_MIN.height, max.height), max.height),
      ),
    }
  }

  /**
   * The floating panel where it's drawn: under the pointer, flying, or at its anchor; `atRest`,
   * where it comes to rest.
   */
  private floatingRect(atRest = false, form = this.viewForm, stacked = true): Rect {
    const [contentWidth, contentHeight] = this.tab.host.win.getContentSize()
    const area = this.anchorArea(contentWidth, contentHeight)
    const size = this.floatingSize(contentWidth, area)
    const drag = atRest ? null : this.dragging
    const dragged = drag && { x: drag.pointer.x - drag.grab.x, y: drag.pointer.y - drag.grab.y }
    const point = dragged || (!atRest && this.flight?.point) || null
    const rect = placeFloatingForm({
      form,
      panelSize: size,
      bubbleSize: BUBBLE,
      area,
      anchor: this.anchor,
      point,
      contentWidth,
      // Held, it stays under the pointer even over the toolbar; let go, it comes back below it.
      highest: dragged ? 0 : this.tab.host.chromeHeight,
      bottomEdge: dragged ? contentHeight : area.y + area.height,
    })
    // At rest, it takes its place among the panels in its corner.
    return point === null && stacked ? this.tab.stack.place(this, form, rect) : rect
  }

  stackEntry() {
    if (!this.shown || this.docked || this.dragging?.moved) return null
    return {
      form: this.viewForm,
      corner: { x: this.anchor.x, y: this.anchor.y },
      rect: this.floatingRect(true, this.viewForm, false),
      leaving: this.viewForm === 'panel' && this.bubbled,
    }
  }

  restack() {
    this.layout()
  }

  /** The view: the panel, and a transparent margin around it for its shadow. */
  private floatingBounds(): Rect {
    const { x, y, width, height } = this.floatingRect()
    return {
      x: x - PANEL_SHADOW_MARGIN,
      y: y - PANEL_SHADOW_MARGIN,
      width: width + PANEL_SHADOW_MARGIN * 2,
      height: height + PANEL_SHADOW_MARGIN * 2,
    }
  }

  private pointerAt(at: { screenX: number; screenY: number }): Point {
    const content = this.tab.host.win.getContentBounds()
    return { x: at.screenX - content.x, y: at.screenY - content.y }
  }

  /**
   * A press on the header. Floating, a flight is caught where it is and the panel follows the
   * pointer from there; the sidebar waits to be pulled off (`drag`).
   */
  grab(at: ChatGrab) {
    if (!this.shown) return
    // The bubble drags once the panel has gone into it.
    if (this.bubbled && this.viewForm !== 'bubble') return
    const pointer = this.pointerAt(at)
    this.pull = null
    if (this.docked) {
      this.pull = { from: pointer, pointer }
      this.readyDockTarget()
      return
    }
    this.tab.stack.raise(this)
    const bubble = this.bubbled
    if (bubble && this.flight) this.caughtAt = Date.now()
    const rect = this.holdFlight() ?? this.floatingRect()
    const corner = cornerPoint(rect, this.anchor)
    this.dragging = {
      pointer,
      grab: { x: pointer.x - corner.x, y: pointer.y - corner.y },
      moved: false,
      bubble,
    }
    this.readyDockTarget()
  }

  drag(dx: number, dy: number) {
    const pull = this.pull
    if (pull) {
      pull.pointer = { x: pull.pointer.x + dx, y: pull.pointer.y + dy }
      if (Math.hypot(pull.pointer.x - pull.from.x, pull.pointer.y - pull.from.y) < PULL_SLOP) return
      this.pull = null
      if (this.docked && this.shown) this.pullOff(pull.from, pull.pointer)
      return
    }
    const drag = this.dragging
    if (!drag || !this.shown || this.docked) return
    drag.pointer = { x: drag.pointer.x + dx, y: drag.pointer.y + dy }
    drag.moved = true
    this.followPointer()
  }

  /** The panel where the pointer has it, and its target if letting go there docks it. */
  private followPointer() {
    const [contentWidth, contentHeight] = this.tab.host.win.getContentSize()
    const rect = this.floatingRect()
    this.anchor = anchorFor(rect, this.anchorArea(contentWidth, contentHeight), this.anchor)
    // The bubble never docks: it only moves between corners.
    const pointer = this.bubbled ? null : this.dragging?.pointer
    this.showDrop(pointer ? this.dropsAt(pointer, contentWidth) : null)
    this.layout()
  }

  /**
   * The edge the pointer is at, if it's close enough to dock there: either edge, the chat's
   * sidebar's too, which it then shares.
   */
  private dropsAt(pointer: Point, contentWidth: number): DockSide | null {
    const reach = (side: DockSide) => DOCK_ZONE + (this.dropping === side ? DOCK_ZONE_HOLD : 0)
    if (pointer.x <= reach('left')) return 'left'
    if (pointer.x >= contentWidth - reach('right')) return 'right'
    return null
  }

  /** Shows where it would dock (its sidebar's place at `side`), or nothing. */
  private showDrop(side: DockSide | null) {
    this.dropping = side
    const { win } = this.tab.host
    if (!side || !this.tab.host.isActive(this.tab)) existingDockTarget(win)?.hide()
    else dockTarget(win).show(this.sidebarRect(side), this.view)
  }

  /** The window's dock target, made now so it's ready by the time the pointer reaches an edge. */
  private readyDockTarget() {
    if (this.tab.host.isActive(this.tab)) dockTarget(this.tab.host.win)
  }

  /** Where the sidebar goes at `side`: the window's full height, as wide as the chat's there. */
  private sidebarRect(side: DockSide): Rect {
    const [contentWidth, contentHeight] = this.tab.host.win.getContentSize()
    const chat = this.tab.chatSidebar()
    const width = chat?.side === side ? chat.width : this.dockedWidth()
    const x = side === 'left' ? 0 : contentWidth - width
    return { x, y: 0, width, height: contentHeight }
  }

  /**
   * The sidebar pulled off by its header: it's the floating panel, under the pointer at the
   * same place in its header as was pressed in the sidebar's, and the drag carries on as the
   * panel's. The canvas widens into the room it leaves.
   */
  private pullOff(from: Point, pointer: Point) {
    const [contentWidth, contentHeight] = this.tab.host.win.getContentSize()
    // As it's drawn: shared, it's as wide as the chat's sidebar.
    const { x: sidebarX, width } = this.view.getBounds()
    const header = this.tab.host.chromeHeight > TOOLBAR_HEIGHT ? TAB_ROW_HEIGHT : TOOLBAR_HEIGHT
    const area = this.anchorArea(contentWidth, contentHeight)
    const size = this.floatingSize(contentWidth, area)
    const across = clamp((from.x - sidebarX) / Math.max(1, width), 0, 1)
    const down = clamp(from.y / header, 0, 1)
    const rect = {
      x: pointer.x - Math.round(across * size.width),
      y: pointer.y - Math.round(down * FLOATING_HEADER),
      ...size,
    }
    const corner: PanelCorner = {
      x: rect.x + rect.width / 2 < contentWidth / 2 ? 'left' : 'right',
      y: 'top',
    }
    this.anchor = anchorFor(rect, area, corner)
    const at = cornerPoint(rect, corner)
    this.dragging = {
      pointer,
      grab: { x: pointer.x - at.x, y: pointer.y - at.y },
      moved: true,
      bubble: false,
    }
    this.setDocked(false)
    if (this.docked || !this.shown) {
      this.dragging = null
      return
    }
    this.followPointer()
  }

  /** Let go: at its edge it docks; anywhere else it's thrown into the corner it's heading for. */
  endDrag(release: Point = { x: 0, y: 0 }) {
    // Pressed on the sidebar's header without pulling it off: a click.
    if (this.pull) {
      this.pull = null
      return
    }
    const drag = this.dragging
    if (!drag || !this.shown || this.docked) {
      this.dragging = null
      if (this.dropping) this.showDrop(null)
      return
    }
    // The resting bubble pressed and let go without moving: a click, which leaves it be.
    if (drag.bubble && !drag.moved && Date.now() - this.caughtAt >= CATCH_CLICK_MS) {
      this.dragging = null
      return
    }
    const rect = this.floatingRect()
    this.dragging = null
    const side = this.dropping
    if (side) {
      this.dropping = null
      this.setDocked(true, side)
      existingDockTarget(this.tab.host.win)?.hide()
      return
    }
    const speed = Math.hypot(release.x, release.y)
    const cap = speed > MAX_THROW_SPEED ? MAX_THROW_SPEED / speed : 1
    const velocity = { x: release.x * cap, y: release.y * cap }
    const [contentWidth, contentHeight] = this.tab.host.win.getContentSize()
    const corner = landingCorner(rect, this.anchorArea(contentWidth, contentHeight), velocity)
    this.anchor = { ...corner, dx: PANEL_MARGIN, dy: PANEL_MARGIN }
    setPrefs({ scmCorner: corner })
    this.fly(rect, velocity, speed > THROW_SPEED ? SPRINGS.thrown : SPRINGS.default)
  }

  /**
   * A bubble drag cut short (hidden, docked, another tab) leaves its anchor wherever the pointer
   * had it, which only the bubble fits: it goes to the corner it's nearest instead.
   */
  private settleBubbleDrag() {
    const drag = this.dragging
    if (!drag?.bubble || !drag.moved) return
    const [contentWidth, contentHeight] = this.tab.host.win.getContentSize()
    const area = this.anchorArea(contentWidth, contentHeight)
    const corner = landingCorner(this.floatingRect(false, 'bubble'), area, { x: 0, y: 0 })
    this.anchor = { ...corner, dx: PANEL_MARGIN, dy: PANEL_MARGIN }
    setPrefs({ scmCorner: corner })
  }

  private fly(from: Rect, velocity: Point, config: SpringConfig) {
    this.stopFlight()
    if (prefersReducedMotion() || !this.tab.host.isActive(this.tab) || !this.shown) {
      this.layout()
      return
    }
    const flight: Flight = new Flight({
      frames: this.tab.host.win.webContents,
      from: cornerPoint(from, this.anchor),
      velocity,
      config,
      target: () => cornerPoint(this.floatingRect(true), this.anchor),
      // Only the view moves; the rest of the layout (the page's state) waits for it to land.
      frame: () => this.view.setBounds(this.floatingBounds()),
      rest: () => {
        if (this.flight === flight) this.flight = null
        this.layout()
      },
    })
    this.flight = flight
    this.layout()
  }

  /** Catches a flight where it is: anchored there, so the panel stays put. */
  private holdFlight(): Rect | null {
    if (!this.flight) return null
    const rect = this.floatingRect()
    this.stopFlight()
    const [contentWidth, contentHeight] = this.tab.host.win.getContentSize()
    this.anchor = anchorFor(rect, this.anchorArea(contentWidth, contentHeight), this.anchor)
    return rect
  }

  private stopFlight() {
    this.flight?.stop()
    this.flight = null
  }

  /** While it shows: hears this opening's SourceControl, and reads git every few seconds. */
  private watch(shown: boolean) {
    const scm = shown ? this.source() : null
    if (this.watching?.scm !== scm) {
      this.watching?.off()
      this.watching = null
      if (scm) {
        const onChange = () => this.send()
        scm.on('change', onChange)
        this.watching = { scm, off: () => scm.off('change', onChange) }
        void scm.refresh()
      }
    }
    if (scm && !this.poll) {
      this.poll = setInterval(() => {
        const { host } = this.tab
        if (this.shown && host.isActive(this.tab) && host.win.isFocused())
          void this.watching?.scm.refresh()
      }, POLL_MS)
    } else if (!scm && this.poll) {
      clearInterval(this.poll)
      this.poll = null
    }
  }

  /** The page's state, when it has changed. */
  private send() {
    const { host, state } = this.tab
    const side = this.side()
    const payload: ScmPanelState = {
      scm: this.watching?.scm.state ?? ({ kind: 'loading' } satisfies ScmState),
      project: state.project?.name ?? null,
      side,
      docked: this.docked,
      form: this.bubbled ? 'bubble' : 'panel',
      corner: { x: this.anchor.x, y: this.anchor.y },
      grouped: this.grouped,
      trafficLights:
        IS_MAC &&
        this.docked &&
        side === 'left' &&
        host.chromeHeight <= TOOLBAR_HEIGHT &&
        !host.win.isFullScreen(),
      tabRow: host.chromeHeight > TOOLBAR_HEIGHT,
      view: getPrefs().scmView,
      icons: getPrefs().scmIcons,
    }
    const json = JSON.stringify(payload)
    if (json === this.sent || this.view.webContents.isDestroyed()) return
    this.sent = json
    this.view.webContents.send(Events.scmPanel, payload)
  }

  /** The page just loaded: what it shows. */
  current(): ScmPanelState {
    this.sent = ''
    this.send()
    return JSON.parse(this.sent || 'null') as ScmPanelState
  }

  get scm() {
    return this.watching?.scm ?? null
  }

  /**
   * One of its edges dragged: the sidebar's toward the canvas, or any edge or corner of the
   * floating panel, kept inside the window and no smaller than its minimum.
   */
  resize(edge: PanelEdge, dx: number, dy: number) {
    if (!this.shown) return
    const [contentWidth, contentHeight] = this.tab.host.win.getContentSize()
    if (this.docked) {
      const left = this.side() === 'left'
      if (edge !== (left ? 'right' : 'left')) return
      // Shared, the sidebar is the chat's width.
      if (this.grouped) {
        this.resizing = 'chat'
        this.tab.resizeChat(edge, dx, 0)
        return
      }
      const max = Math.max(MIN_WIDTH, contentWidth * MAX_SHARE)
      this.width = Math.round(clamp(this.dockedWidth() + (left ? dx : -dx), MIN_WIDTH, max))
      this.resizing = 'docked'
      this.tab.layout()
      return
    }
    this.holdFlight()
    this.dragging = null
    const area = this.anchorArea(contentWidth, contentHeight)
    const max = maxFloatingSize(contentWidth, area, FLOAT_MIN.height)
    // Its own edges, as if alone in its corner: its place in a stack stays on top of them.
    const panel = this.floatingRect(false, this.viewForm, false)
    let left = panel.x
    let top = panel.y
    let right = panel.x + panel.width
    let bottom = panel.y + panel.height
    const [moveX, moveY] = [Math.round(dx), Math.round(dy)]
    if (edge.includes('left')) {
      left = clamp(left + moveX, Math.max(0, right - max.width), right - FLOAT_MIN.width)
    } else if (edge.includes('right')) {
      right = clamp(right + moveX, left + FLOAT_MIN.width, Math.min(contentWidth, left + max.width))
    }
    if (edge.startsWith('top')) {
      const highest = Math.max(this.tab.host.chromeHeight, bottom - max.height)
      top = clamp(top + moveY, highest, bottom - FLOAT_MIN.height)
    } else if (edge.startsWith('bottom')) {
      const lowest = Math.min(area.y + area.height, top + max.height)
      bottom = clamp(bottom + moveY, top + FLOAT_MIN.height, lowest)
    }
    this.size = { width: right - left, height: bottom - top }
    this.anchor = anchorFor({ x: left, y: top, ...this.size }, area, this.anchor)
    this.resizing = 'floating'
    this.layout()
  }

  endResize() {
    if (this.resizing === 'chat') this.tab.endResizeChat()
    else if (this.resizing === 'docked') setPrefs({ scmSidebarWidth: this.width })
    else if (this.resizing === 'floating') {
      setPrefs({ scmSize: this.size })
      // Anchored by the corner it's nearest now, so it keeps its place as the window resizes.
      const [contentWidth, contentHeight] = this.tab.host.win.getContentSize()
      const rect = this.floatingRect(false, this.viewForm, false)
      const area = this.anchorArea(contentWidth, contentHeight)
      this.anchor = anchorFor(rect, area, {
        x: rect.x + rect.width / 2 < area.x + area.width / 2 ? 'left' : 'right',
        y: rect.y + rect.height / 2 < area.y + area.height / 2 ? 'top' : 'bottom',
      })
    }
    this.resizing = null
  }

  /** Asks the user, as a sheet on the window; true to go ahead. */
  private async confirm({
    message,
    detail,
    button,
  }: {
    message: string
    detail: string
    button: string
  }) {
    const win = this.tab.host.win
    if (win.isDestroyed()) return false
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      message,
      detail,
      buttons: [button, 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    })
    return response === 0
  }

  /** The panel's Trust button: the trust prompt, then git can run. */
  async trust() {
    const root = this.tab.state.project?.root
    if (!root) return
    const name = promptName(this.tab.state.project?.name ?? root)
    const trusted = await askToTrust(
      root,
      {
        message: `Trust “${name}” to use source control?`,
        detail:
          'Source control runs git in this folder, and git can run the project’s own code (its hooks). Gui trusts the folder from then on, as it does when you start your app or the chat there.',
        buttons: ['Trust', 'Cancel'],
      },
      this.tab.host.win,
    )
    if (trusted) await this.scm?.refresh()
  }

  /**
   * The branch menu under the page's branch button (`at`, in the page): local branches, the
   * remote ones in a submenu, and Create Branch…, which the page asks for itself. Resolves
   * with 'create' for that, else null; switching happens here.
   */
  async branchMenu(at: Point): Promise<'create' | null> {
    const scm = this.scm
    if (!scm) return null
    const branches = await scm.branches()
    const local = branches.filter((branch) => !branch.remote)
    const remote = branches.filter((branch) => branch.remote)
    return new Promise((resolve) => {
      let chosen: 'create' | null = null
      const template: MenuItemConstructorOptions[] = [
        { label: 'Create Branch…', click: () => (chosen = 'create') },
        { type: 'separator' },
        ...local.map(
          (branch): MenuItemConstructorOptions => ({
            label: branch.name,
            type: 'checkbox',
            checked: branch.current,
            click: () => void (branch.current ? undefined : scm.checkout(branch.name)),
          }),
        ),
      ]
      if (remote.length)
        template.push(
          { type: 'separator' },
          {
            label: 'Remote Branches',
            submenu: remote.map((branch) => ({
              label: branch.name,
              click: () => void scm.checkout(branch.name),
            })),
          },
        )
      this.popup(template, at, () => resolve(chosen))
    })
  }

  /** The project's Git Graph window: its history as a graph, beside the project's window. */
  openGraph() {
    const scm = this.source()
    const project = this.tab.state.project
    if (scm && project) openGitGraph(scm, project.name)
  }

  /** The panel's "…": the actions with no button of their own. */
  moreMenu(at: Point) {
    const scm = this.scm
    const state = scm?.state
    if (!scm || state?.kind !== 'repo') return
    const changes = state.changes.files.map((file) => file.path)
    const staged = state.staged.files.map((file) => file.path)
    const idle = state.busy === null
    const { scmView: view, scmIcons: icons } = getPrefs()
    const viewAs = (next: 'tree' | 'list') => {
      setPrefs({ scmView: next })
      this.send()
    }
    const iconsAs = (next: IconThemeId) => {
      setPrefs({ scmIcons: next })
      this.send()
    }
    this.popup(
      [
        { label: 'Refresh', click: () => void scm.refresh() },
        { label: 'Open Git Graph', click: () => this.openGraph() },
        { type: 'separator' },
        {
          label: 'View as Tree',
          type: 'radio',
          checked: view === 'tree',
          click: () => viewAs('tree'),
        },
        {
          label: 'View as List',
          type: 'radio',
          checked: view === 'list',
          click: () => viewAs('list'),
        },
        {
          label: 'File Icons',
          submenu: ICON_THEMES.map((theme) => ({
            label: theme.label,
            type: 'radio' as const,
            checked: icons === theme.id,
            click: () => iconsAs(theme.id),
          })),
        },
        { type: 'separator' },
        { label: 'Fetch', enabled: idle && state.hasRemote, click: () => void scm.fetch() },
        { label: 'Pull', enabled: idle && !!state.upstream, click: () => void scm.pull() },
        { label: 'Push', enabled: idle && state.hasRemote, click: () => void scm.push() },
        { type: 'separator' },
        {
          label: 'Stage All Changes',
          enabled: idle && changes.length > 0,
          click: () => void scm.stage({ group: 'changes', paths: changes }),
        },
        {
          label: 'Unstage All Changes',
          enabled: idle && staged.length > 0,
          click: () => void scm.unstage({ group: 'staged', paths: staged }),
        },
        {
          label: 'Discard All Changes…',
          enabled: idle && changes.length > 0,
          click: () => void scm.discard({ group: 'changes', paths: changes }),
        },
      ],
      at,
    )
  }

  private popup(template: MenuItemConstructorOptions[], at: Point, closed?: () => void) {
    const win = this.tab.host.win
    if (win.isDestroyed()) return closed?.()
    const bounds = this.view.getBounds()
    Menu.buildFromTemplate(template).popup({
      window: win,
      x: Math.round(bounds.x + at.x),
      y: Math.round(bounds.y + at.y),
      callback: closed,
    })
  }

  activate() {
    this.tab.host.win.contentView.addChildView(this.view)
  }

  deactivate() {
    this.settleBubbleDrag()
    this.dragging = null
    this.pull = null
    if (this.dropping) {
      this.dropping = null
      existingDockTarget(this.tab.host.win)?.hide(true)
    }
    this.flight?.finish()
    this.tab.host.win.contentView.removeChildView(this.view)
  }

  dispose() {
    this.stopFlight()
    this.settleForm('panel')
    this.watching?.off()
    this.watching = null
    if (this.poll) clearInterval(this.poll)
    this.poll = null
    if (!this.view.webContents.isDestroyed()) this.view.webContents.close()
  }
}
