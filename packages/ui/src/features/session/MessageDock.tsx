import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { EDGE_FADE_PX } from './useEdgeFade.js'

export const DOCK_ROOM = 'scroll-pb-(--dock-room) pb-(--dock-room) [--dock-room:calc(var(--dock-height,0px)+1rem)]'

export const DOCK_FADE = `calc(var(--dock-height, 0px) + ${EDGE_FADE_PX}px)`

export const DOCK_SHADOW = '[--card-shadow:var(--shadow-dock-raised)]'

export function MessageDock({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useHeightAs('--dock-height', ref)
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 top-header z-20 flex flex-col">
      <div ref={ref} className="mt-auto">
        {children}
      </div>
    </div>
  )
}

export function useHeightAs(property: '--dock-height' | '--composer-height', ref: RefObject<HTMLElement | null>, drawn = true) {
  useLayoutEffect(() => {
    const el = ref.current
    const pane = el?.closest<HTMLElement>('[data-dock-pane]')
    if (!drawn || !el || !pane) return
    const measure = () => pane.style.setProperty(property, `${el.offsetHeight}px`)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [property, ref, drawn])
}
