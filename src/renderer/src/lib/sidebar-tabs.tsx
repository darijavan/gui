import { gui } from './api'
import { cn } from './cn'

const TABS = [
  { id: 'chat', label: 'Chat' },
  { id: 'scm', label: 'Source Control' },
] as const

/**
 * The tabs of the sidebar the chat and source control share when both dock at the same edge.
 * Each is its own page, so each draws these in its header, with its own tab selected; the
 * other asks main to come to the front.
 */
export function SidebarTabs({ active }: { active: 'chat' | 'scm' }) {
  return (
    <div role="tablist" aria-label="Sidebar" className="flex min-w-0 items-center gap-0.5">
      {TABS.map((tab) => {
        const selected = tab.id === active
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className={cn(
              'h-6 min-w-0 shrink truncate rounded-md px-2 text-body outline-none focus-visible:ring-2 focus-visible:ring-accent-soft',
              selected ? 'bg-fill font-medium text-fg' : 'text-muted hover:bg-hover hover:text-fg',
            )}
            onClick={() => {
              if (!selected) gui.showSidebarTab(tab.id)
            }}
          >
            {tab.label}
          </button>
        )
      })}
    </div>
  )
}
