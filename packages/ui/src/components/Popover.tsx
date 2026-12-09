import { useRef, type CSSProperties, type KeyboardEventHandler, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { elementOf, useAnchoredPlacement, type Anchor } from './anchored.js'
import { usePresence } from './presence.js'
import { useDismiss } from './useDismiss.js'

export const POPOVER_SIDES = ['below', 'above'] as const
export type PopoverSide = (typeof POPOVER_SIDES)[number]

/** It comes from the side it opens on and leaves the same way, its shadow cast away from its anchor (design-system.md §9) */
const SIDES = {
  below: { enter: 'cc-drop', leave: 'cc-drop-out', shadow: 'shadow-(--shadow-popover)' },
  above: { enter: 'cc-hang', leave: 'cc-hang-out', shadow: 'shadow-(--shadow-popover-up)' },
} as const

type SurfaceProps = {
  side?: PopoverSide
  /** Closing: the exit plays and presses pass through */
  leaving?: boolean
  /** Its width; Popover adds its placing */
  className?: string
  style?: CSSProperties
  role?: string
  testId?: string
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>
  surfaceRef?: RefObject<HTMLDivElement | null>
  children: ReactNode
}

/** What a popover looks like, unplaced: Popover draws it in the body under its anchor, the gallery draws it in place */
export function PopoverSurface({ side = 'below', leaving = false, className = '', style, role, testId, onKeyDown, surfaceRef, children }: SurfaceProps) {
  const { enter, leave, shadow } = SIDES[side]
  return (
    <div
      ref={surfaceRef}
      role={role}
      data-testid={testId}
      onKeyDown={onKeyDown}
      className={`${className} overflow-y-auto rounded-lg border border-line bg-surface-raised p-1 ${shadow} ${leaving ? `${leave} pointer-events-none` : enter}`}
      style={style}
    >
      {children}
    </div>
  )
}

type PopoverProps = Omit<SurfaceProps, 'side' | 'leaving'> & {
  open: boolean
  onClose: () => void
  /** What it hangs off: an element, or the point of a right-click. While it closes a null anchor keeps it where it was */
  anchor: Anchor
  /** The button that opens it: a press on it is not outside (its click toggles), and Escape gives it the keyboard back */
  trigger?: HTMLElement | null
  /** The side tried first: it opens on the other when that has more room */
  side?: PopoverSide
  align?: 'left' | 'right'
}

/**
 * A layer hung off a button or a point, written once: drawn into the body and fixed, so no panel's overflow or opacity
 * reaches it, placed inside the window (`useAnchoredPlacement`), closed by Escape, an outside press or the window losing
 * focus (`useDismiss`), and kept for its exit (`usePresence`). Its parts are mounted only while it shows.
 */
export function Popover(props: PopoverProps) {
  const { shown, leaving } = usePresence(props.open)
  return shown ? <Placed {...props} leaving={leaving} /> : null
}

function Placed({ open, onClose, anchor, trigger = null, side = 'below', align = 'left', leaving, className = '', style, surfaceRef, ...surface }: PopoverProps & { leaving: boolean }) {
  const own = useRef<HTMLDivElement>(null)
  const ref = surfaceRef ?? own
  const place = useAnchoredPlacement(anchor, ref, true, { align, side })
  useDismiss({ open, onClose, refs: [ref, { current: elementOf(anchor) }, { current: trigger }], returnFocusTo: trigger })
  return createPortal(
    <PopoverSurface
      {...surface}
      surfaceRef={ref}
      side={place?.above ? 'above' : place ? 'below' : side}
      leaving={leaving}
      className={`fixed z-40 ${className}`}
      style={{ ...style, top: place?.top ?? 0, left: place?.left ?? 0, maxHeight: place?.maxHeight, visibility: place ? 'visible' : 'hidden' }}
    />,
    document.body,
  )
}
