import type { ElementComparison, PageComparison, PreviewFrame, TurnComparison } from './types'

/**
 * A turn's before and after pictures, as the chat loads them: `gui-shot://<project>/<id>.jpg`.
 * Main keeps the files (main/turn-shots.ts); history holds only these addresses.
 */
export const TURN_SHOT_URL = /^gui-shot:\/\/([a-f0-9]{32})\/([a-f0-9-]{36})\.jpg$/

export const turnShotUrl = (project: string, id: string) => `gui-shot://${project}/${id}.jpg`

/** The picture's id, or null for anything that isn't a turn picture's address. */
export function turnShotId(url: unknown): string | null {
  return typeof url === 'string' ? (TURN_SHOT_URL.exec(url)?.[2] ?? null) : null
}

/** Every picture a turn's comparison refers to. */
export function comparisonShotIds(comparison: unknown): string[] {
  if (!comparison || typeof comparison !== 'object') return []
  const { element, page } = comparison as Record<string, unknown>
  const ids: string[] = []
  for (const view of [element, page]) {
    if (!view || typeof view !== 'object') continue
    const { before, after } = view as Record<string, unknown>
    for (const url of [before, after]) {
      const id = turnShotId(url)
      if (id) ids.push(id)
    }
  }
  return ids
}

const isSize = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 100_000

const isCoordinate = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 100_000

function settleFrame(value: unknown): PreviewFrame | null {
  if (!value || typeof value !== 'object') return null
  const { width, height, before } = value as Record<string, unknown>
  if (!isSize(width) || !isSize(height) || !before || typeof before !== 'object') return null
  const rect = before as Record<string, unknown>
  if (!isCoordinate(rect.x) || !isCoordinate(rect.y) || !isSize(rect.width) || !isSize(rect.height))
    return null
  return {
    width: width as number,
    height: height as number,
    before: {
      x: rect.x as number,
      y: rect.y as number,
      width: rect.width as number,
      height: rect.height as number,
    },
  }
}

/** A CSS color as `cornerColor` writes it, and nothing else. */
const FILL = /^rgb\(\d{1,3} \d{1,3} \d{1,3}\)$/

function settleElement(value: unknown): ElementComparison | undefined {
  if (!value || typeof value !== 'object') return undefined
  const data = value as Record<string, unknown>
  if (!turnShotId(data.before) || !turnShotId(data.after)) return undefined
  const size = data.size as Record<string, unknown> | undefined
  return {
    before: data.before as string,
    after: data.after as string,
    ...(size && isSize(size.width) && isSize(size.height)
      ? { size: { width: size.width as number, height: size.height as number } }
      : {}),
    frame: settleFrame(data.frame),
    fill: typeof data.fill === 'string' && FILL.test(data.fill) ? data.fill : null,
  }
}

function settlePage(value: unknown): PageComparison | undefined {
  if (!value || typeof value !== 'object') return undefined
  const data = value as Record<string, unknown>
  if (!turnShotId(data.before) || !turnShotId(data.after)) return undefined
  if (!isSize(data.width) || !isSize(data.height)) return undefined
  return {
    before: data.before as string,
    after: data.after as string,
    width: data.width as number,
    height: data.height as number,
  }
}

/**
 * A turn's comparison as saved history holds it: only pictures at Gui's own addresses, with
 * both a before and an after. The file is just JSON on disk, so anything else goes.
 */
export function settleComparison(value: unknown): TurnComparison | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { element, page } = value as Record<string, unknown>
  const settled: TurnComparison = {}
  const elementView = settleElement(element)
  const pageView = settlePage(page)
  if (elementView) settled.element = elementView
  if (pageView) settled.page = pageView
  return settled.element || settled.page ? settled : undefined
}
