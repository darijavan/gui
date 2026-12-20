import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, type NativeImage, protocol } from 'electron'
import { MAX_TURN_SHOT_BYTES, MAX_TURN_SHOT_EDGE, MAX_TURN_SHOTS_BYTES } from '../shared/bounded'
import { TURN_SHOT_URL, turnShotUrl } from '../shared/turn-shots'
import type { PreviewFrame, Rect } from '../shared/types'

/**
 * A turn's before and after pictures, kept per project in Gui's own data, one JPEG each:
 * `turn-shots/<project>/<id>.jpg`. The chat's history holds their `gui-shot://` addresses
 * (shared/turn-shots.ts). Once a launch, the pictures no saved chat refers to go, and the
 * oldest past MAX_TURN_SHOTS_BYTES; Settings' "Chats" clears them with the chats.
 */

export const turnShotProjectKey = (root: string) =>
  createHash('sha256').update(root).digest('hex').slice(0, 32)

export const turnShotsDir = () => join(app.getPath('userData'), 'turn-shots')

const FILE = /^([a-f0-9-]{36})\.jpg$/
/** A picture this new is left by the sweep: its chat may not have been saved yet. */
const SWEEP_GRACE_MS = 60 * 60 * 1000
const QUALITY = 82
/** Tried when a picture at QUALITY is over MAX_TURN_SHOT_BYTES (a busy, photo-heavy page). */
const SMALLER_QUALITY = 60

/** The page in view as a turn started: its "before" picture, and what its "after" must match. */
export interface PageBefore {
  image: NativeImage
  /** The part of the page it shows, in page CSS pixels: the "after" pictures the same part */
  area: Rect
  /** The page's address: another page after the turn isn't something to compare */
  url: string
  /** The viewport's width: a different one (another device) lays the page out anew */
  viewportWidth: number
}

/** The picked element after a turn, framed as it was picked (`previewFrame`). */
export interface ElementAfter {
  image: NativeImage
  frame: PreviewFrame | null
}

/** A page's address without its query or fragment: the same page, whatever its state says. */
export function pageAddress(url: string) {
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return ''
  }
}

/** A turn picture as an agent is sent it; null when it's gone, or not one of Gui's. */
export async function readTurnShot(url: string | null | undefined) {
  const match = url ? TURN_SHOT_URL.exec(url) : null
  if (!match) return null
  const file = join(turnShotsDir(), match[1] as string, `${match[2]}.jpg`)
  const data = await readFile(file).catch(() => null)
  if (!data || data.length > MAX_TURN_SHOT_BYTES) return null
  return { data: data.toString('base64'), mimeType: 'image/jpeg' }
}

/** Projects swept since launch. */
const swept = new Set<string>()

/** `image` no larger than MAX_TURN_SHOT_EDGE on its long edge. */
function fit(image: NativeImage, edge = MAX_TURN_SHOT_EDGE) {
  const { width, height } = image.getSize()
  const scale = Math.min(1, edge / Math.max(width, height))
  if (scale >= 1) return image
  return image.resize({
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    quality: 'good',
  })
}

/** As a JPEG within MAX_TURN_SHOT_BYTES, or null when even a smaller one isn't. */
export function encodeTurnShot(image: NativeImage, size?: { width: number; height: number }) {
  if (image.isEmpty()) return null
  const sized = size
    ? image.resize({
        width: Math.max(1, Math.round(size.width)),
        height: Math.max(1, Math.round(size.height)),
        quality: 'good',
      })
    : fit(image)
  const jpeg = sized.toJPEG(QUALITY)
  if (jpeg.length <= MAX_TURN_SHOT_BYTES) return { jpeg, size: sized.getSize() }
  const smaller = sized.toJPEG(SMALLER_QUALITY)
  return smaller.length <= MAX_TURN_SHOT_BYTES ? { jpeg: smaller, size: sized.getSize() } : null
}

export class TurnShots {
  private readonly key: string
  private disposed = false

  constructor(root: string) {
    this.key = turnShotProjectKey(root)
  }

  private get folder() {
    return join(turnShotsDir(), this.key)
  }

  /** Saves a picture encoded by `encodeTurnShot`; its address, or null when it couldn't be. */
  async save(jpeg: Buffer): Promise<string | null> {
    if (this.disposed || jpeg.length > MAX_TURN_SHOT_BYTES) return null
    const id = randomUUID()
    try {
      await mkdir(this.folder, { recursive: true })
      await writeFile(join(this.folder, `${id}.jpg`), jpeg)
      return turnShotUrl(this.key, id)
    } catch (error) {
      console.error('[gui] failed to save a turn picture', error)
      return null
    }
  }

  /** Removes pictures saved for a comparison that then wasn't kept (the turn changed meanwhile). */
  async discard(urls: string[]) {
    for (const url of urls) {
      const match = TURN_SHOT_URL.exec(url)
      if (match?.[1] !== this.key) continue
      await rm(join(this.folder, `${match[2]}.jpg`), { force: true }).catch(() => undefined)
    }
  }

  /**
   * Once a launch, removes the project's pictures no saved chat refers to, then the oldest
   * left past MAX_TURN_SHOTS_BYTES. `referenced` is null when that can't be known (an
   * unreadable chat), which skips the first part: the cap still holds.
   */
  async sweep(referenced: () => Promise<Set<string> | null>) {
    if (swept.has(this.key)) return
    swept.add(this.key)
    const keep = await referenced()
    if (this.disposed) return
    await sweepFolder(this.folder, keep, Date.now())
  }

  dispose() {
    this.disposed = true
  }
}

/** See `TurnShots.sweep`; exported for its test. */
export async function sweepFolder(folder: string, keep: Set<string> | null, now: number) {
  const kept: { file: string; bytes: number; at: number }[] = []
  for (const name of await readdir(folder).catch(() => [] as string[])) {
    const id = FILE.exec(name)?.[1]
    if (!id) continue
    const file = join(folder, name)
    const info = await stat(file).catch(() => null)
    if (!info) continue
    const young = now - info.mtimeMs < SWEEP_GRACE_MS
    if (keep && !keep.has(id) && !young) {
      await rm(file, { force: true }).catch(() => undefined)
      continue
    }
    kept.push({ file, bytes: info.size, at: info.mtimeMs })
  }
  let total = kept.reduce((sum, each) => sum + each.bytes, 0)
  kept.sort((a, b) => a.at - b.at)
  for (const each of kept) {
    if (total <= MAX_TURN_SHOTS_BYTES) break
    await rm(each.file, { force: true }).catch(() => undefined)
    total -= each.bytes
  }
}

/**
 * Serves turn pictures to Gui's own pages. Only Gui's UI session has the protocol; previewed
 * pages can't read them. So any origin may read one's pixels (CORS), as with `gui-thumb`.
 */
export function registerTurnShotProtocol() {
  protocol.handle('gui-shot', async (request) => {
    try {
      const match = TURN_SHOT_URL.exec(request.url.replace(/\/$/, ''))
      if (!match || !['GET', 'HEAD'].includes(request.method))
        return new Response(null, { status: 404 })
      const file = join(turnShotsDir(), match[1] as string, `${match[2]}.jpg`)
      const info = await stat(file)
      if (!info.isFile() || info.size > MAX_TURN_SHOT_BYTES)
        return new Response(null, { status: 404 })
      const image = request.method === 'HEAD' ? null : await readFile(file)
      return new Response(image, {
        headers: {
          'Content-Type': 'image/jpeg',
          // A picture never changes once saved: its address is new each time.
          'Cache-Control': 'private, max-age=31536000, immutable',
          'Access-Control-Allow-Origin': '*',
        },
      })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
}
