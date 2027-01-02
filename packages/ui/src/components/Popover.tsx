import { useEffect, useRef, type CSSProperties, type KeyboardEventHandler, type MouseEventHandler, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { elementOf, useAnchoredPlacement, type Anchor } from './anchored.js'
import { useFocusReturn } from './focusReturn.js'
import { usePresence } from './presence.js'
import { OuterLayer, useLayer } from './outerLayer.js'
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
  onContextMenu?: MouseEventHandler<HTMLDivElement>
  surfaceRef?: RefObject<HTMLDivElement | null>
  children: ReactNode
}

export function PopoverSurface({ side = 'below', leaving = false, className = '', style, role, label, testId, onKeyDown, onContextMenu, surfaceRef, children }: SurfaceProps) {
  const { enter, leave, shadow } = SIDES[side]
  const Box = role === 'menu' ? 'context-menu' : 'div'
  return (
    <Box
      ref={surfaceRef}
      role={role}
      tabIndex={role === 'dialog' ? -1 : undefined}
      aria-label={label}
      data-testid={testId}
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
      className={`${className} block overflow-y-auto rounded-lg border border-line bg-surface-raised p-1 outline-none ${shadow} ${leaving ? `${leave} pointer-events-none` : enter}`}
      style={style}
    >
      {children}
    </Box>
  )
}

type PopoverProps = Omit<SurfaceProps, 'side' | 'leaving'> & {
  open: boolean
  onClose: () => void
  anchor: Anchor
  trigger?: HTMLElement | null
  side?: PopoverSide
  align?: 'left' | 'right'
  closeOnBlur?: boolean | 'into-frame'
  focusOn?: string
}

export function Popover(props: PopoverProps) {
  const { shown, leaving } = usePresence(props.open)
  return shown ? <PlacedPopover {...props} leaving={leaving} /> : null
}

export function PlacedPopover({ open, onClose, anchor, trigger, side = 'below', align = 'left', closeOnBlur, focusOn, leaving, className = '', style, surfaceRef, ...surface }: PopoverProps & { leaving: boolean }) {
  const own = useRef<HTMLDivElement>(null)
  const ref = surfaceRef ?? own
  const place = useAnchoredPlacement(anchor, ref, true, { align, side })
  const anchored = elementOf(anchor)
  const opener = trigger ?? anchored
  const { layer, inside } = useLayer(ref, open)
  useDismiss({ layer, open, onClose, refs: [ref, { current: anchored }, { current: opener }], returnFocusTo: opener, closeOnBlur })
  const takesFocus = open && (surface.role === 'dialog' || focusOn !== undefined)
  const placed = place !== null
  useFocusReturn(takesFocus, ref, opener)
  useEffect(() => {
    if (!takesFocus || !placed) return
    const target = focusOn ? ref.current?.querySelector<HTMLElement>(focusOn) : ref.current
    target?.focus({ preventScroll: true })
  }, [takesFocus, focusOn, placed, ref, trigger])
  return createPortal(
    <OuterLayer.Provider value={layer}>
    <PopoverSurface
      {...surface}
      surfaceRef={ref}
      side={place?.above ? 'above' : place ? 'below' : side}
      leaving={leaving}
      className={`fixed ${inside ? 'z-60' : 'z-40'} ${className}`}
      style={{ ...style, top: place?.top ?? 0, left: place?.left ?? 0, maxHeight: place?.maxHeight, visibility: place ? 'visible' : 'hidden' }}
    />
    </OuterLayer.Provider>,
    document.body,
  )
}
