import {
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { BUBBLE, PANEL_SHADOW_MARGIN } from '../../../shared/layout'
import { CHAT_FORMS, type ChatForm, type ChatGrab, type PanelCorner } from '../../../shared/types'
import { gui } from '../lib/api'
import { cn } from '../lib/cn'
import { createPostDragClickGuard, dragWithSlop, trackDrag } from '../lib/pointer-drag'
import { Morph } from './morph'

/**
 * A floating panel (the chat's, source control's) as the panel or its bubble, each at the view's
 * anchored corner, morphing between them (morph.ts). Main keeps the view at the larger form's
 * size meanwhile, and shrinks it once told (`onMorphed`) the morph is done. The form on its way
 * out is inert. A press in the panel brings it to the front of those stacked with it (the bubble's
 * own press does: see `useBubble`'s `grab`).
 */
export function FloatingForms({
  form,
  corner,
  morphKey,
  panel,
  bubble,
  keepPanel = false,
  focusInPanel,
  onMorphed,
}: {
  form: ChatForm
  corner: PanelCorner
  /** Changes when main starts waiting on another morph report */
  morphKey?: unknown
  panel: ReactNode
  bubble: ReactNode
  /**
   * Gone into the bubble, the panel stays mounted, out of rendering: it keeps its state, and the
   * view shrinking around the bubble doesn't lay it out again at the bubble's size.
   */
  keepPanel?: boolean
  /** What gets the keyboard in the panel when it comes back from the bubble */
  focusInPanel: string
  /** Every form but `shown` is out of sight */
  onMorphed: (shown: ChatForm) => void
}) {
  const elements = useRef<Partial<Record<ChatForm, HTMLElement | null>>>({})
  const morph = useRef<Morph | null>(null)
  const morphed = useRef(onMorphed)
  morphed.current = onMorphed
  /** Forms still drawn: the current one, and any still morphing away. */
  const [drawn, setDrawn] = useState<ChatForm[]>([form])
  const { x: cornerX, y: cornerY } = corner

  // biome-ignore lint/correctness/useExhaustiveDependencies: morphKey re-reports to main.
  useLayoutEffect(() => {
    // Mounted with the form, so the morph styles it before the first paint.
    setDrawn((forms) => (forms.includes(form) ? forms : [...forms, form]))
    // The control that was pressed is in the form going away, now inert: the keyboard moves on
    // to the form taking its place.
    const active = document.activeElement
    const left = CHAT_FORMS.some(
      (each) => each !== form && elements.current[each]?.contains(active),
    )
    if (left && document.hasFocus()) {
      const layer = elements.current[form]
      const next =
        layer?.querySelector<HTMLElement>(form === 'panel' ? focusInPanel : 'button') ??
        layer?.querySelector<HTMLElement>('button')
      next?.focus({ preventScroll: true })
    }
    morph.current ??= new Morph(form, {
      element: (each) => elements.current[each] ?? null,
      gone: (shown) => {
        setDrawn([shown])
        morphed.current(shown)
      },
    })
    morph.current.to(form, { x: cornerX, y: cornerY })
  }, [form, cornerX, cornerY, morphKey])
  useEffect(() => () => morph.current?.stop(), [])

  const layer = (each: ChatForm) => ({
    'data-chat-form': each,
    ref: (el: HTMLElement | null) => {
      elements.current[each] = el
    },
    inert: each !== form,
    className: cn('absolute', form !== each && 'pointer-events-none'),
  })
  const shows = (each: ChatForm) => each === form || drawn.includes(each)

  return (
    <div className="relative h-dvh">
      {(shows('panel') || keepPanel) && (
        <div
          {...layer('panel')}
          onPointerDownCapture={() => gui.panelPressed()}
          style={{
            inset: PANEL_SHADOW_MARGIN,
            contentVisibility: shows('panel') ? undefined : 'hidden',
          }}
        >
          {panel}
        </div>
      )}
      {shows('bubble') && (
        <div
          {...layer('bubble')}
          style={{
            [cornerX]: PANEL_SHADOW_MARGIN,
            [cornerY]: PANEL_SHADOW_MARGIN,
            width: BUBBLE.width,
            height: BUBBLE.height,
          }}
        >
          {bubble}
        </div>
      )}
    </div>
  )
}

/** How far the pointer moves before pressing a bubble drags it instead of clicking it. */
const BUBBLE_DRAG_SLOP = 5

/**
 * A floating panel's bubble button: pressed and moved, it drags (`grab`, `drag`, `end`); just
 * pressed, `clicked` says the click is the user's, not the end of a drag. Under the pointer or
 * reached with the keyboard, it tells main, so the bubbles stacked beside it make room.
 */
export function useBubble(calls: {
  grab: (at: ChatGrab) => void
  drag: (dx: number, dy: number) => void
  end: (velocity: { x: number; y: number }) => void
}) {
  const guard = useRef<ReturnType<typeof createPostDragClickGuard> | null>(null)
  guard.current ??= createPostDragClickGuard()
  useEffect(
    () => () => {
      guard.current?.dispose()
      // Gone, it's no longer under the pointer.
      gui.bubbleHover(false)
    },
    [],
  )
  const props = {
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) return
      const button = event.currentTarget
      const clickGuard = guard.current
      clickGuard?.reset()
      const { screenX, screenY, clientX, clientY } = event
      calls.grab({ screenX, screenY, clientX, clientY })
      const gate = dragWithSlop(
        BUBBLE_DRAG_SLOP,
        (dx, dy) => {
          clickGuard?.arm()
          calls.drag(dx, dy)
        },
        (velocity, dragged) => {
          calls.end(velocity)
          if (!dragged) return
          // Off the bubble, so Space or Enter afterwards doesn't open the panel.
          button.blur()
          clickGuard?.release()
        },
      )
      trackDrag(event, gate.move, gate.end)
    },
    onPointerEnter: () => gui.bubbleHover(true),
    onPointerLeave: () => gui.bubbleHover(false),
    onFocus: (event: FocusEvent<HTMLButtonElement>) => {
      if (event.currentTarget.matches(':focus-visible')) gui.bubbleHover(true)
    },
    onBlur: () => gui.bubbleHover(false),
  }
  const clicked = (event: MouseEvent) => !guard.current?.shouldSuppress(event.detail)
  return { props, clicked }
}
