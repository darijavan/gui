import { ROW_HEIGHT } from './graph-cell'

/** The chosen commit's details, open under its row (`at`), and how tall they are */
export interface Gap {
  at: number
  height: number
}

/** Where a row starts: the rows under the open details move down by their height. */
export const rowTop = (index: number, gap: Gap | null) =>
  index * ROW_HEIGHT + (gap && index > gap.at ? gap.height : 0)

export const tableHeight = (rows: number, gap: Gap | null) => rows * ROW_HEIGHT + (gap?.height ?? 0)

/** The row at a point down the table; in the details, the commit they're for. */
export function rowAt(y: number, gap: Gap | null) {
  const below = gap ? (gap.at + 1) * ROW_HEIGHT : Number.POSITIVE_INFINITY
  if (!gap || y < below) return Math.floor(y / ROW_HEIGHT)
  if (y < below + gap.height) return gap.at
  return Math.floor((y - gap.height) / ROW_HEIGHT)
}
