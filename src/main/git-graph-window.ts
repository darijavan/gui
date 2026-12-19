import {
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron'
import type { GraphMenuTarget, GraphPrompt, GraphRef, GraphWindowState } from '../shared/git-graph'
import { Events } from '../shared/ipc'
import type { Point } from '../shared/types'
import { windowChrome } from './os'
import { getPrefs, prefsEvents } from './prefs'
import { guardAppContents, loadRenderer, PRELOAD } from './renderer'
import type { ResetMode, SourceControl } from './source-control'
import { followSurface, surfaceColor } from './theme'
import { focusWindow, showWindow } from './window-presentation'

/** How often git is read while the window has the keyboard, as the panel does in sight */
const POLL_MS = 3000

const short = (hash: string) => hash.slice(0, 7)

const RESET_MODES: ResetMode[] = ['soft', 'mixed', 'hard']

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

  /**
   * The right-click menu for a commit, or a branch or tag, at `at` in the page. Choices that
   * could lose work, or that rewrite history, ask first on this window. Resolves with what the
   * page must ask a name for; null for anything else.
   */
  async menu(target: GraphMenuTarget, at: Point): Promise<GraphPrompt | null> {
    const state = this.scm.state
    if (state.kind !== 'repo') return null
    const [refs, head] = await Promise.all([this.scm.graphRefs(), this.scm.headCommit()])
    // Nothing that changes the repo while git is busy, or while a merge or rebase is under way.
    const idle = state.busy === null && state.operation === null
    const onto = state.branch ?? 'HEAD'
    const ask = (next: GraphPrompt) => () => {
      this.pending = next
    }
    let template: MenuItemConstructorOptions[]
    if (target.kind === 'commit') {
      const { hash } = target
      const atHead = hash === head
      template = [
        { label: 'Add Tag…', enabled: idle, click: ask({ kind: 'tag', hash }) },
        { label: 'Create Branch…', enabled: idle, click: ask({ kind: 'branch', hash }) },
        { type: 'separator' },
        {
          label: 'Checkout…',
          enabled: idle && !(atHead && state.branch === null),
          click: () => void this.checkoutCommit(hash),
        },
        {
          label: 'Cherry Pick…',
          enabled: idle && !atHead && head !== null,
          click: () => void this.cherryPick(hash, onto),
        },
        { label: 'Revert…', enabled: idle, click: () => void this.revert(hash, onto) },
        { type: 'separator' },
        {
          label: `Merge into ${onto}…`,
          enabled: idle && !atHead && head !== null,
          click: () => void this.merge(hash, `commit ${short(hash)}`, onto),
        },
        {
          label: `Rebase ${onto} on This Commit…`,
          enabled: idle && !atHead && head !== null,
          click: () => void this.rebase(hash, `commit ${short(hash)}`, onto),
        },
        {
          label: `Reset ${onto} to This Commit…`,
          enabled: idle && !atHead && head !== null,
          click: () => void this.reset(hash, onto),
        },
        // Each branch and tag on it, with its own menu: the labels' right-click, by keyboard.
        ...(() => {
          const here = refs.filter((ref) => ref.hash === hash)
          if (!here.length) return []
          const context = { idle, onto, current: state.branch, head }
          return [
            { type: 'separator' as const },
            ...here.map(
              (ref): MenuItemConstructorOptions => ({
                label:
                  ref.kind === 'tag'
                    ? `Tag ${ref.name}`
                    : ref.kind === 'remote'
                      ? `Remote Branch ${ref.name}`
                      : `Branch ${ref.name}`,
                submenu: this.refMenu(ref, context),
              }),
            ),
          ]
        })(),
        { type: 'separator' },
        { label: 'Copy Commit Hash', click: () => clipboard.writeText(hash) },
        {
          label: 'Copy Commit Subject',
          click: () =>
            void this.scm.commitDetails(hash).then((details) => {
              if (details) clipboard.writeText(details.message.split('\n')[0] ?? '')
            }),
        },
      ]
    } else {
      const ref = refs.find((each) => each.ref === target.ref)
      if (!ref) return null
      template = this.refMenu(ref, { idle, onto, current: state.branch, head })
    }
    return new Promise((resolve) => this.popup(template, at, () => resolve(this.pending)))
  }

  private refMenu(
    ref: GraphRef,
    {
      idle,
      onto,
      current,
      head,
    }: { idle: boolean; onto: string; current: string | null; head: string | null },
  ): MenuItemConstructorOptions[] {
    const scm = this.scm
    const isCurrent = ref.kind === 'head' && ref.name === current
    const atHead = ref.hash === head
    const what = ref.kind === 'tag' ? `tag ${ref.name}` : ref.name
    const copy: MenuItemConstructorOptions = {
      label: ref.kind === 'tag' ? 'Copy Tag Name' : 'Copy Branch Name',
      click: () => clipboard.writeText(ref.name),
    }
    const joins: MenuItemConstructorOptions[] = [
      {
        label: `Merge into ${onto}…`,
        enabled: idle && !isCurrent && !atHead && head !== null,
        click: () => void this.merge(ref.ref, what, onto),
      },
      {
        label: `Rebase ${onto} on ${ref.kind === 'tag' ? 'Tag' : 'Branch'}…`,
        enabled: idle && !isCurrent && !atHead && head !== null,
        click: () => void this.rebase(ref.ref, what, onto),
      },
    ]
    if (ref.kind === 'head')
      return [
        {
          label: 'Checkout Branch',
          enabled: idle && !isCurrent,
          click: () => void scm.checkoutRef(ref.ref),
        },
        {
          label: 'Rename Branch…',
          enabled: idle,
          click: () => {
            this.pending = { kind: 'rename', ref: ref.ref, name: ref.name }
          },
        },
        {
          label: 'Delete Branch…',
          enabled: idle && !isCurrent,
          click: () => void this.deleteBranch(ref),
        },
        { type: 'separator' },
        ...joins,
        { type: 'separator' },
        copy,
      ]
    if (ref.kind === 'remote')
      return [
        {
          label: 'Checkout Branch',
          enabled: idle,
          click: () => void scm.checkoutRef(ref.ref),
        },
        {
          label: 'Delete Remote Branch…',
          enabled: idle,
          click: () => void this.deleteRemoteBranch(ref),
        },
        { type: 'separator' },
        ...joins,
        { type: 'separator' },
        copy,
      ]
    return [
      {
        label: 'Checkout Tag…',
        enabled: idle,
        click: () => void this.checkoutCommit(ref.hash, `tag ${ref.name}`),
      },
      { label: 'Delete Tag…', enabled: idle, click: () => void this.deleteTag(ref) },
      { type: 'separator' },
      ...joins,
      { type: 'separator' },
      copy,
    ]
  }

  /** A choice from refMenu that the page asks a name for: the menu's answer once it closes. */
  private pending: GraphPrompt | null = null

  private popup(template: MenuItemConstructorOptions[], at: Point, closed: () => void) {
    if (this.win.isDestroyed()) return closed()
    this.pending = null
    Menu.buildFromTemplate(template).popup({
      window: this.win,
      x: Math.round(at.x),
      y: Math.round(at.y),
      callback: closed,
    })
  }

  /**
   * Asks on this window; true to go ahead, and whether its checkbox was ticked. Cancel is
   * the default, so Return never does something that can't be undone.
   */
  private async confirm(options: {
    message: string
    detail: string
    button: string
    checkbox?: string
    checked?: boolean
    warning?: boolean
  }): Promise<{ ok: boolean; checked: boolean }> {
    if (this.win.isDestroyed()) return { ok: false, checked: false }
    const { response, checkboxChecked } = await dialog.showMessageBox(this.win, {
      type: options.warning ? 'warning' : 'question',
      message: options.message,
      detail: options.detail,
      buttons: [options.button, 'Cancel'],
      defaultId: options.warning ? 1 : 0,
      cancelId: 1,
      checkboxLabel: options.checkbox,
      checkboxChecked: options.checked ?? false,
    })
    return { ok: response === 0, checked: checkboxChecked }
  }

  private async checkoutCommit(hash: string, what = `commit ${short(hash)}`) {
    const { ok } = await this.confirm({
      message: `Check out ${what}?`,
      detail:
        'You’ll be on no branch (a detached HEAD). Commits you make there belong to no branch until you create one for them.',
      button: 'Checkout',
    })
    if (ok) await this.scm.checkoutCommit(hash)
  }

  private async cherryPick(hash: string, onto: string) {
    const { ok } = await this.confirm({
      message: `Cherry-pick commit ${short(hash)} onto ${onto}?`,
      detail:
        'Its change is made again as a new commit there (a merge’s, against its first parent). If it conflicts, the cherry-pick stops for you to resolve it.',
      button: 'Cherry Pick',
    })
    if (ok) await this.scm.cherryPick(hash)
  }

  private async revert(hash: string, onto: string) {
    const { ok } = await this.confirm({
      message: `Revert commit ${short(hash)}?`,
      detail: `A new commit on ${onto} undoes its change (a merge’s, against its first parent).`,
      button: 'Revert',
    })
    if (ok) await this.scm.revert(hash)
  }

  private async merge(target: string, what: string, onto: string) {
    const { ok, checked } = await this.confirm({
      message: `Merge ${what} into ${onto}?`,
      detail: 'If it conflicts, the merge stops for you to resolve it.',
      button: 'Merge',
      checkbox: 'Create a merge commit even if it could fast-forward',
    })
    if (ok) await this.scm.merge(target, checked)
  }

  private async rebase(target: string, what: string, onto: string) {
    const { ok } = await this.confirm({
      message: `Rebase ${onto} on ${what}?`,
      detail: `The commits on ${onto} that ${what} doesn’t have are made again on top of it, with new hashes. If you’ve pushed them, pushing again needs a force push.`,
      button: 'Rebase',
      warning: true,
    })
    if (ok) await this.scm.rebase(target)
  }

  /** Reset asks how far, defaulting to Mixed; Hard can't be undone. */
  private async reset(hash: string, onto: string) {
    if (this.win.isDestroyed()) return
    const { response } = await dialog.showMessageBox(this.win, {
      type: 'warning',
      message: `Reset ${onto} to commit ${short(hash)}?`,
      detail:
        'Soft keeps the changes of the commits after it staged. Mixed keeps them in your files, unstaged. Hard throws them away, with every uncommitted change: it can’t be undone.',
      buttons: ['Soft', 'Mixed', 'Hard', 'Cancel'],
      defaultId: 1,
      cancelId: 3,
    })
    const mode = RESET_MODES[response]
    if (mode) await this.scm.reset(hash, mode)
  }

  private async deleteBranch(ref: GraphRef) {
    const { ok, checked } = await this.confirm({
      message: `Delete branch ${ref.name}?`,
      detail:
        'Its commits stay while another branch or tag has them. Git refuses to delete one whose commits nothing else has, unless you force it.',
      button: 'Delete',
      checkbox: 'Force: delete it even with commits no other branch has',
      warning: true,
    })
    if (ok) await this.scm.deleteBranch(ref.ref, checked)
  }

  private async deleteRemoteBranch(ref: GraphRef) {
    const { ok } = await this.confirm({
      message: `Delete ${ref.name} from its remote?`,
      detail: 'This deletes the branch on the remote, for everyone who uses it.',
      button: 'Delete',
      warning: true,
    })
    if (ok) await this.scm.deleteRemoteBranch(ref.ref)
  }

  private async deleteTag(ref: GraphRef) {
    const { ok } = await this.confirm({
      message: `Delete tag ${ref.name}?`,
      detail: 'Only here: if it was pushed, it stays on the remote.',
      button: 'Delete',
      warning: true,
    })
    if (ok) await this.scm.deleteTag(ref.ref)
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
