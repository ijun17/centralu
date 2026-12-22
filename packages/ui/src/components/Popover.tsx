import { useRef, type CSSProperties, type KeyboardEventHandler, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { elementOf, useAnchoredPlacement, type Anchor } from './anchored.js'
import { usePresence } from './presence.js'
import { useDismiss } from './useDismiss.js'

export const POPOVER_SIDES = ['below', 'above'] as const
export type PopoverSide = (typeof POPOVER_SIDES)[number]

const SIDES = {
  below: { enter: 'cc-drop', leave: 'cc-drop-out', shadow: 'shadow-(--shadow-popover)' },
  above: { enter: 'cc-hang', leave: 'cc-hang-out', shadow: 'shadow-(--shadow-popover-up)' },
} as const

type SurfaceProps = {
  side?: PopoverSide
  leaving?: boolean
  className?: string
  style?: CSSProperties
  role?: string
  label?: string
  testId?: string
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>
  surfaceRef?: RefObject<HTMLDivElement | null>
  children: ReactNode
}

export function PopoverSurface({ side = 'below', leaving = false, className = '', style, role, label, testId, onKeyDown, surfaceRef, children }: SurfaceProps) {
  const { enter, leave, shadow } = SIDES[side]
  return (
    <div
      ref={surfaceRef}
      role={role}
      aria-label={label}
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
  anchor: Anchor
  trigger?: HTMLElement | null
  side?: PopoverSide
  align?: 'left' | 'right'
}

export function Popover(props: PopoverProps) {
  const { shown, leaving } = usePresence(props.open)
  return shown ? <Placed {...props} leaving={leaving} /> : null
}

function Placed({ open, onClose, anchor, trigger, side = 'below', align = 'left', leaving, className = '', style, surfaceRef, ...surface }: PopoverProps & { leaving: boolean }) {
  const own = useRef<HTMLDivElement>(null)
  const ref = surfaceRef ?? own
  const place = useAnchoredPlacement(anchor, ref, true, { align, side })
  const anchored = elementOf(anchor)
  const opener = trigger ?? anchored
  useDismiss({ open, onClose, refs: [ref, { current: anchored }, { current: opener }], returnFocusTo: opener })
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
