import { useEffect, useState, type RefObject } from 'react'

export function useRealSize(ref: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [width, setWidth] = useState(1200)
  const [height, setHeight] = useState(800)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = (w: number, h: number) => {
      const zoom = Number(getComputedStyle(document.documentElement).getPropertyValue('--text-zoom')) || 1
      setWidth(w * zoom)
      setHeight(h * zoom)
    }
    const ro = new ResizeObserver(([e]) => {
      if (e) measure(e.contentRect.width, e.contentRect.height)
    })
    ro.observe(el)
    const s = getComputedStyle(el)
    measure(
      el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight),
      el.clientHeight - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom),
    )
    return () => ro.disconnect()
  }, [ref])
  return { width, height }
}
