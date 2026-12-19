import { useEffect, useRef, useState } from 'react'
import type { GraphRef } from '../../../shared/git-graph'
import { ChevronDown, GitBranch } from '../lib/icons'
import {
  GroupLabel,
  MenuRow,
  Popover,
  PopoverNote,
  type PopoverPlacement,
  PopoverSearch,
  placePopover,
} from '../lib/surface'
import { Button } from '../lib/ui'

/**
 * Which branches the graph shows, as Git Graph's Branches dropdown: all of them, or the ones
 * ticked here (and what they came from). Ticking one while all show shows only it.
 */
export function BranchFilter({
  refs,
  remotes,
  shown,
  onChange,
}: {
  refs: GraphRef[]
  /** Remote branches are offered too */
  remotes: boolean
  /** Full ref names shown; null for all */
  shown: string[] | null
  onChange: (refs: string[] | null) => void
}) {
  const button = useRef<HTMLButtonElement>(null)
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null)
  const [filter, setFilter] = useState('')
  const close = () => {
    setPlacement(null)
    setFilter('')
  }
  useEffect(() => {
    if (!placement) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setPlacement(null)
      setFilter('')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [placement])

  const offered = refs.filter(
    (ref) =>
      (ref.kind === 'head' || (ref.kind === 'remote' && (remotes || shown?.includes(ref.ref)))) &&
      ref.name.toLowerCase().includes(filter.trim().toLowerCase()),
  )
  const local = offered.filter((ref) => ref.kind === 'head')
  const remote = offered.filter((ref) => ref.kind === 'remote')
  const label =
    shown === null
      ? 'All Branches'
      : shown.length === 1
        ? (refs.find((ref) => ref.ref === shown[0])?.name ?? '1 branch')
        : `${shown.length} branches`
  const toggle = (ref: string) => {
    const next = new Set(shown ?? [])
    if (next.has(ref)) next.delete(ref)
    else next.add(ref)
    onChange(next.size ? [...next] : null)
  }

  return (
    <>
      <Button
        ref={button}
        size="sm"
        variant="secondary"
        icon={GitBranch}
        trailingIcon={ChevronDown}
        aria-haspopup="listbox"
        aria-expanded={placement !== null}
        className="max-w-60"
        onClick={() =>
          placement ? close() : button.current && setPlacement(placePopover(button.current))
        }
      >
        <span className="truncate">{label}</span>
      </Button>
      {placement && (
        <>
          {/* Anywhere else closes it. */}
          <button
            type="button"
            aria-label="Close"
            tabIndex={-1}
            className="fixed inset-0 z-popover cursor-default"
            onClick={close}
          />
          <Popover placement={{ ...placement, width: 300 }} role="dialog" aria-label="Branches">
            <PopoverSearch
              aria-label="Filter branches"
              placeholder="Filter branches"
              autoFocus
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            <div role="listbox" aria-multiselectable className="flex flex-col overflow-y-auto p-1">
              <MenuRow
                as="button"
                role="option"
                aria-selected={shown === null}
                selected={shown === null}
                onClick={() => onChange(null)}
              >
                Show All
              </MenuRow>
              {local.length > 0 && <GroupLabel className="px-2 pt-2 pb-1">Branches</GroupLabel>}
              {local.map((ref) => (
                <MenuRow
                  key={ref.ref}
                  as="button"
                  role="option"
                  aria-selected={!!shown?.includes(ref.ref)}
                  selected={!!shown?.includes(ref.ref)}
                  onClick={() => toggle(ref.ref)}
                >
                  {ref.name}
                </MenuRow>
              ))}
              {remote.length > 0 && (
                <GroupLabel className="px-2 pt-2 pb-1">Remote Branches</GroupLabel>
              )}
              {remote.map((ref) => (
                <MenuRow
                  key={ref.ref}
                  as="button"
                  role="option"
                  aria-selected={!!shown?.includes(ref.ref)}
                  selected={!!shown?.includes(ref.ref)}
                  onClick={() => toggle(ref.ref)}
                >
                  {ref.name}
                </MenuRow>
              ))}
              {!local.length && !remote.length && <PopoverNote>No branches match.</PopoverNote>}
            </div>
          </Popover>
        </>
      )}
    </>
  )
}
