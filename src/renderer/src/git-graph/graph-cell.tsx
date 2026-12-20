import type { GraphLine, GraphRow } from '../../../shared/git-graph'

/** A commit's row, and the room each lane takes across */
export const ROW_HEIGHT = 26
export const LANE_WIDTH = 16
/** Before the first lane, and after the last */
const INSET = 16
/** The graph column's narrowest: room for its heading */
const MIN_WIDTH = 56
const MID = ROW_HEIGHT / 2

/** The lanes' colors, as Git Graph has them: each new lane the next, round again past the last. */
export const LANE_COLORS = [
  '#0085d9',
  '#d9008f',
  '#00b309',
  '#d98500',
  '#a300d9',
  '#e5322e',
  '#00a89e',
  '#c42fcc',
  '#6aad00',
  '#dc5b23',
  '#6f24d6',
  '#c9a000',
]

export const laneColor = (color: number) => LANE_COLORS[color % LANE_COLORS.length] ?? '#888'

const x = (lane: number) => INSET + lane * LANE_WIDTH

/** The graph's width for `lanes` lanes. */
export const graphWidth = (lanes: number) =>
  Math.max(MIN_WIDTH, INSET * 2 + Math.max(0, lanes - 1) * LANE_WIDTH)

/** A line from (x1, y1) to (x2, y2): straight in one lane, a smooth bend from one to another. */
function path(line: GraphLine, top: number, bottom: number) {
  const [x1, x2] = [x(line.from), x(line.to)]
  if (x1 === x2) return `M${x1} ${top}V${bottom}`
  const bend = (bottom - top) * 0.8
  return `M${x1} ${top}C${x1} ${top + bend} ${x2} ${bottom - bend} ${x2} ${bottom}`
}

/**
 * One row's part of the graph: the lanes coming in at its top, those leaving at its bottom, and
 * the commit's dot. The rows' parts meet at their edges, so the lines run on unbroken.
 */
export function GraphCell({
  row,
  width,
  head,
  worktree,
  belowWorktree,
  onDot,
}: {
  row: GraphRow
  width: number
  /** HEAD's commit: a ring instead of a dot */
  head: boolean
  /** The Uncommitted Changes row: a dashed ring, its line to HEAD dashed */
  worktree: boolean
  /** The row under Uncommitted Changes: what comes in at its top is that dashed line */
  belowWorktree: boolean
  /** The pointer came onto the dot (where it is), or left it (null) */
  onDot?: (dot: DOMRect | null) => void
}) {
  const color = laneColor(row.color)
  const cx = x(row.lane)
  return (
    <svg
      width={width}
      height={ROW_HEIGHT}
      className="block shrink-0 overflow-visible"
      aria-hidden="true"
      fill="none"
      strokeWidth={2}
    >
      {row.up.map((line) => (
        <path
          key={`u${line.from}-${line.to}`}
          d={path(line, 0, MID)}
          stroke={belowWorktree ? 'var(--color-muted)' : laneColor(line.color)}
          strokeDasharray={belowWorktree ? '2 3' : undefined}
        />
      ))}
      {row.down.map((line) => (
        <path
          key={`d${line.from}-${line.to}`}
          d={path(line, MID, ROW_HEIGHT)}
          stroke={worktree ? 'var(--color-muted)' : laneColor(line.color)}
          strokeDasharray={worktree ? '2 3' : undefined}
        />
      ))}
      {worktree ? (
        <circle
          cx={cx}
          cy={MID}
          r={4}
          stroke="var(--color-muted)"
          strokeDasharray="2 2"
          fill="var(--color-canvas)"
        />
      ) : head ? (
        <circle
          cx={cx}
          cy={MID}
          r={4.5}
          stroke={color}
          strokeWidth={2.5}
          fill="var(--color-canvas)"
        />
      ) : (
        <circle cx={cx} cy={MID} r={4} fill={color} />
      )}
      {onDot && (
        // A target a little larger than the dot, so it's easy to rest the pointer on.
        <circle
          cx={cx}
          cy={MID}
          r={8}
          fill="transparent"
          className="pointer-events-auto"
          onPointerEnter={(event) => onDot(event.currentTarget.getBoundingClientRect())}
          onPointerLeave={() => onDot(null)}
        />
      )}
    </svg>
  )
}
