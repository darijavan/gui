import { useEffect, useState } from 'react'
import { MAX_CARD_BRANCHES } from '../../../shared/bounded'
import type { CommitContains, GraphRef } from '../../../shared/git-graph'
import { gui } from '../lib/api'
import { Popover } from '../lib/surface'
import { Spinner } from '../lib/ui'
import { RefLabel } from './ref-label'

/** How long the pointer rests on a dot before its card shows: passing over the graph shows none. */
const HOVER_DELAY = 250

/** A commit's dot the pointer is on: which commit, its lane's color, and where the dot is. */
export interface DotHover {
  hash: string
  color: number
  dot: DOMRect
}

/**
 * Beside a commit's dot while the pointer rests on it, as VS Code's Git Graph has it: the
 * commit, whether HEAD has it, and the branches that do. It only tells; it takes no input.
 */
export function CommitCard({
  hover,
  refs,
  branch,
}: {
  hover: DotHover
  refs: GraphRef[]
  branch: string | null
}) {
  const [shown, setShown] = useState(false)
  const [contains, setContains] = useState<CommitContains | null | 'loading'>('loading')
  useEffect(() => {
    let live = true
    // Git is asked only once the pointer has rested: sweeping over the graph asks nothing.
    const timer = setTimeout(() => {
      setShown(true)
      gui.graphContains(hover.hash).then(
        (next) => live && setContains(next),
        () => live && setContains(null),
      )
    }, HOVER_DELAY)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [hover.hash])
  if (!shown) return null
  // It grows away from the nearer edge of the window: down from a dot in the top half, up
  // from one in the bottom half.
  const low = hover.dot.top > window.innerHeight / 2
  return (
    <Popover
      role="tooltip"
      className="pointer-events-none fixed z-popover max-w-md"
      style={{
        left: hover.dot.right + 8,
        ...(low
          ? { bottom: window.innerHeight - hover.dot.bottom - 4 }
          : { top: hover.dot.top - 4 }),
      }}
    >
      {contains === 'loading' ? (
        <div className="flex items-center gap-2 px-3 py-2 text-small">
          <span className="font-semibold">Commit {hover.hash.slice(0, 7)}</span>
          <Spinner />
        </div>
      ) : (
        <CommitCardBody
          hash={hover.hash}
          color={hover.color}
          refs={refs}
          branch={branch}
          contains={contains}
        />
      )}
    </Popover>
  )
}

export function CommitCardBody({
  hash,
  color,
  refs,
  branch = null,
  contains,
}: {
  hash: string
  color: number
  /** The checked-out branch, drawn as the graph draws it */
  branch?: string | null
  /** Every ref the graph knows, to draw a branch as the graph does */
  refs: GraphRef[]
  /** Null when git couldn't say */
  contains: CommitContains | null
}) {
  const known = new Map(refs.map((ref) => [ref.ref, ref]))
  const branches = (contains?.refs ?? []).flatMap((ref) => known.get(ref) ?? [])
  const more = branches.length - MAX_CARD_BRANCHES
  return (
    <div className="flex flex-col text-small">
      <p className="px-3 py-1.5 text-center font-semibold">Commit {hash.slice(0, 7)}</p>
      {contains && (
        <>
          <p className="border-t-hairline border-line px-3 py-1.5">
            {contains.head
              ? 'This commit is included in HEAD'
              : 'This commit isn’t included in HEAD'}
          </p>
          <div className="flex flex-wrap items-center gap-1 border-t-hairline border-line px-3 py-1.5">
            {branches.length ? (
              <>
                <span className="mr-0.5">Branches:</span>
                {branches.slice(0, MAX_CARD_BRANCHES).map((ref) => (
                  <RefLabel
                    key={ref.ref}
                    gitRef={ref}
                    color={color}
                    checkedOut={ref.kind === 'head' && ref.name === branch}
                  />
                ))}
                {more > 0 && <span className="text-muted">and {more.toLocaleString()} more</span>}
              </>
            ) : (
              <span className="text-muted">No branch has this commit</span>
            )}
          </div>
        </>
      )}
    </div>
  )
}
