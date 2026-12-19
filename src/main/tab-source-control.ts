import { dialog, Menu, type MenuItemConstructorOptions, WebContentsView } from 'electron'
import { ICON_THEMES, type IconThemeId } from '../shared/icon-theme'
import { Events } from '../shared/ipc'
import { TOOLBAR_HEIGHT } from '../shared/layout'
import { IS_MAC } from '../shared/platform'
import type { ScmPanelState, ScmState } from '../shared/source-control'
import type { Point } from '../shared/types'
import { getPrefs, setPrefs } from './prefs'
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

/** What the source control panel needs from its tab. */
export interface SourceControlOwner {
  readonly id: string
  host: TabHost
  readonly resources: ProjectResources
  readonly disposed: boolean
  readonly state: TabState
  patch(patch: Partial<TabState>): void
  layout(): void
}

/**
 * The source control panel: its own page in a view of its own, like the chat's, docked at the
 * window's edge opposite the chat's sidebar. It shows the project's git repository (main's
 * SourceControl, one per opening) and reads it again every few seconds while it's in sight.
 */
export class SourceControlPanel {
  readonly view: WebContentsView
  private width = getPrefs().scmSidebarWidth
  private resizing = false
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

  /** Opposite the chat's sidebar, so the two never share an edge. */
  side(): 'left' | 'right' {
    return getPrefs().chatSidebarSide === 'left' ? 'right' : 'left'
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

  /** ⇧⌘G and the toolbar's button: shows or hides the panel. */
  toggle() {
    this.setVisible(!this.tab.state.scmVisible)
  }

  setVisible(visible: boolean) {
    if (visible && (!this.tab.state.project || this.tab.state.remote || this.tab.state.board))
      return
    this.tab.patch({ scmVisible: visible })
    this.tab.layout()
    if (visible) {
      void this.source()?.refresh()
      if (this.tab.host.isActive(this.tab)) this.view.webContents.focus()
    } else if (this.tab.host.win.isFocused()) this.tab.host.win.webContents.focus()
  }

  /** Places the view and tells the chrome how much room it takes; the active tab only. */
  layout() {
    const shown = this.shown
    const width = shown ? this.dockedWidth() : 0
    const side = this.side()
    if (width !== this.tab.state.scmWidth || side !== this.tab.state.scmSide)
      this.tab.patch({ scmWidth: width, scmSide: side })
    this.watch(shown)
    if (this.tab.disposed || !this.tab.host.isActive(this.tab)) return
    this.view.setVisible(shown && !this.tab.host.sheetShown)
    if (!shown) return
    const [contentWidth, contentHeight] = this.tab.host.win.getContentSize()
    this.view.setBounds({
      x: side === 'left' ? 0 : contentWidth - width,
      y: 0,
      width,
      height: Math.max(0, contentHeight),
    })
    this.send()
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
      trafficLights:
        IS_MAC &&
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

  /** The edge toward the canvas, dragged by `dx`. */
  resize(dx: number) {
    if (!this.shown) return
    const [contentWidth] = this.tab.host.win.getContentSize()
    const grow = this.side() === 'left' ? dx : -dx
    this.width = Math.round(
      clamp(this.dockedWidth() + grow, MIN_WIDTH, Math.max(MIN_WIDTH, contentWidth * MAX_SHARE)),
    )
    this.resizing = true
    this.tab.layout()
  }

  endResize() {
    if (!this.resizing) return
    this.resizing = false
    setPrefs({ scmSidebarWidth: this.width })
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
    this.tab.host.win.contentView.removeChildView(this.view)
  }

  dispose() {
    this.watching?.off()
    this.watching = null
    if (this.poll) clearInterval(this.poll)
    this.poll = null
    if (!this.view.webContents.isDestroyed()) this.view.webContents.close()
  }
}
