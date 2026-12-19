import type { GraphRef } from '../../../shared/git-graph'
import { cn } from '../lib/cn'
import { GitBranch, Tag } from '../lib/icons'
import { laneColor } from './graph-cell'

/**
 * A branch, remote branch or tag on its commit, edged in its lane's color as Git Graph has
 * them; the checked-out branch filled. `head` alone: a detached HEAD.
 */
export function RefLabel({
  gitRef,
  head = false,
  color,
  checkedOut = false,
  onMenu,
}: {
  gitRef?: GraphRef
  head?: boolean
  color: number
  checkedOut?: boolean
  /** Right-clicked: its own menu, not its commit's */
  onMenu?: (event: React.MouseEvent<HTMLElement>) => void
}) {
  const lane = laneColor(color)
  const kind = head ? 'head' : (gitRef?.kind ?? 'head')
  const Icon = kind === 'tag' ? Tag : GitBranch
  const name = head ? 'HEAD' : (gitRef?.name ?? '')
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a right-click shortcut; its commit's menu, which the keyboard reaches, has the same actions in a submenu.
    <span
      onContextMenu={onMenu}
      title={
        head
          ? 'HEAD (detached)'
          : kind === 'tag'
            ? `Tag ${name}`
            : kind === 'remote'
              ? `Remote branch ${name}`
              : checkedOut
                ? `${name} (checked out)`
                : `Branch ${name}`
      }
      className={cn(
        'flex h-[18px] max-w-56 shrink-0 items-center gap-1 rounded-sm border px-1 text-caption',
        checkedOut || head ? 'font-semibold text-fg' : 'text-fg',
        kind === 'remote' && 'italic text-muted',
      )}
      style={{
        borderColor: lane,
        backgroundColor:
          checkedOut || head ? `color-mix(in srgb, ${lane} 22%, transparent)` : undefined,
      }}
    >
      <Icon className="size-3 shrink-0" aria-hidden="true" />
      <span className="truncate">{name}</span>
    </span>
  )
}
