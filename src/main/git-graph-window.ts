import { BrowserWindow, type WebContents } from 'electron'
import type { GraphWindowState } from '../shared/git-graph'
import { Events } from '../shared/ipc'
import { windowChrome } from './os'
import { getPrefs, prefsEvents } from './prefs'
import { guardAppContents, loadRenderer, PRELOAD } from './renderer'
import type { SourceControl } from './source-control'
import { followSurface, surfaceColor } from './theme'
import { focusWindow, showWindow } from './window-presentation'

/** How often git is read while the window has the keyboard, as the panel does in sight */
const POLL_MS = 3000

/**
 * The Git Graph window: one per project opening, beside the project's window, showing its
 * history as a graph (renderer git-graph/). It reads through the opening's SourceControl, so
 * the same trust, the same repo and the same git; it closes when the opening ends. Reading
 * only: nothing here changes the repo.
 */
class GitGraphWindow {
  readonly win: BrowserWindow
  private version = 0
  /** What `graphVersion` said last; a new answer bumps `version` */
  private signature: string | null = null
  private checking = false
  private again = false
  private poll: NodeJS.Timeout | null = null
  private readonly offs: (() => void)[] = []

  constructor(
    readonly scm: SourceControl,
    private readonly project: string,
  ) {
    const win = new BrowserWindow({
      width: 1180,
      height: 760,
      minWidth: 640,
      minHeight: 400,
      show: false,
      title: `Git Graph — ${project}`,
      ...windowChrome(),
      backgroundColor: surfaceColor(),
      webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true },
    })
    this.win = win
    followSurface(win)
    guardAppContents(win.webContents)
    win.once('ready-to-show', () => showWindow(win))
    // The page sets its own title; the window keeps the project's name in it.
    win.on('page-title-updated', (event) => event.preventDefault())
    win.on('focus', () => {
      void scm.refresh()
      this.poll ??= setInterval(() => void scm.refresh(), POLL_MS)
    })
    win.on('blur', () => this.stopPolling())
    win.on('closed', () => this.closed())

    const onChange = () => {
      this.send()
      void this.check()
    }
    const onDispose = () => {
      if (!win.isDestroyed()) win.close()
    }
    const onPrefs = () => this.send()
    scm.on('change', onChange)
    scm.on('dispose', onDispose)
    prefsEvents.on('change', onPrefs)
    this.offs.push(
      () => scm.off('change', onChange),
      () => scm.off('dispose', onDispose),
      () => prefsEvents.off('change', onPrefs),
    )
    loadRenderer(win.webContents, 'git-graph').catch((error) =>
      console.error('[gui] failed to load git graph', error),
    )
    void this.check()
  }

  state(): GraphWindowState {
    return {
      project: this.project,
      scm: this.scm.state,
      icons: getPrefs().scmIcons,
      version: this.version,
    }
  }

  private send() {
    if (this.win.isDestroyed()) return
    this.win.webContents.send(Events.graphWindow, this.state())
  }

  /** Reads where the refs and HEAD are; when they've moved, the page reads the log again. */
  private async check() {
    if (this.checking) {
      this.again = true
      return
    }
    this.checking = true
    try {
      do {
        this.again = false
        const signature = await this.scm.graphVersion().catch(() => null)
        if (this.win.isDestroyed()) return
        if (signature !== this.signature) {
          this.signature = signature
          this.version++
          this.send()
        }
      } while (this.again)
    } finally {
      this.checking = false
    }
  }

  show() {
    showWindow(this.win)
    focusWindow(this.win)
  }

  private stopPolling() {
    if (this.poll) clearInterval(this.poll)
    this.poll = null
  }

  private closed() {
    this.stopPolling()
    for (const off of this.offs.splice(0)) off()
    if (windows.get(this.scm) === this) windows.delete(this.scm)
  }
}

const windows = new Map<SourceControl, GitGraphWindow>()

/** Shows the opening's Git Graph window, opening it the first time. */
export function openGitGraph(scm: SourceControl, project: string) {
  if (scm.isDisposed) return
  const open = windows.get(scm)
  if (open && !open.win.isDestroyed()) return open.show()
  windows.set(scm, new GitGraphWindow(scm, project))
}

/** The Git Graph window whose page `wc` is, for its messages; null for any other page. */
export function gitGraphFor(wc: WebContents): GitGraphWindow | null {
  for (const each of windows.values())
    if (!each.win.isDestroyed() && each.win.webContents === wc) return each
  return null
}
