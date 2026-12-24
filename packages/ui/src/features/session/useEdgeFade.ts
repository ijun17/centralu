import { useCallback, useEffect, useRef, type DependencyList, type RefObject } from 'react'

export const EDGE_FADE_PX = 28

export function edgeFadeLevels(pos: { scrollTop: number; scrollHeight: number; clientHeight: number }): { top: number; bottom: number } {
  const above = pos.scrollTop
  const below = pos.scrollHeight - pos.clientHeight - pos.scrollTop
  const level = (distance: number) => Math.round(Math.min(1, Math.max(0, distance - 1) / EDGE_FADE_PX) * 50) / 50
  return { top: level(above), bottom: level(below) }
}

export function useEdgeFade(scrollRef: RefObject<HTMLElement | null>, resync: DependencyList, sticking?: RefObject<boolean>) {
  const top = useRef<HTMLDivElement>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const shown = useRef({ top: -1, bottom: -1 })
  const apply = useCallback(() => {
    const el = scrollRef.current
    if (!el || !top.current || !bottom.current) return
    const next = edgeFadeLevels(el)
    if (sticking?.current) next.bottom = 0
    if (next.top !== shown.current.top) top.current.style.opacity = String(next.top)
    if (next.bottom !== shown.current.bottom) bottom.current.style.opacity = String(next.bottom)
    shown.current = next
  }, [scrollRef, sticking])
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    el.addEventListener('scroll', apply, { passive: true })
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(apply)
    for (const box of [el, ...el.children]) resize?.observe(box)
    apply()
    return () => {
      el.removeEventListener('scroll', apply)
      resize?.disconnect()
    }
  }, [scrollRef, apply])
  useEffect(apply, resync)
  return { top, bottom }
}
