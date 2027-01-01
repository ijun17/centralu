import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { BAR_OVER_ATTR, registerBarLane, SCROLLING_ATTR } from './scrollShown.js'

const MIN_THUMB = 24

export function OverlayScrollbar({
  scrollRef,
  onDrag,
  testId,
}: {
  scrollRef: RefObject<HTMLElement | null>
  onDrag?: () => void
  testId?: string
}) {
  const [thumb, setThumb] = useState<{ top: number; height: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [over, setOver] = useState(false)
  const [scrolling, setScrolling] = useState(false)
  const frame = useRef(0)
  const lane = useRef<HTMLDivElement>(null)

  const measure = useCallback(() => {
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(() => {
      const el = scrollRef.current
      if (!el) return
      const { scrollTop, scrollHeight, clientHeight } = el
      if (scrollHeight <= clientHeight + 1) return setThumb(null)
      const height = Math.max(MIN_THUMB, (clientHeight / scrollHeight) * clientHeight)
      const top = (scrollTop / (scrollHeight - clientHeight)) * (clientHeight - height)
      setThumb((t) =>
        t && Math.abs(t.top - top) < 0.5 && Math.abs(t.height - height) < 0.5 ? t : { top, height },
      )
    })
  }, [scrollRef])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    el.addEventListener('scroll', measure, { passive: true })
    const sizes = new ResizeObserver(measure)
    const watchChildren = () => {
      sizes.disconnect()
      sizes.observe(el)
      for (const child of Array.from(el.children)) sizes.observe(child)
      measure()
    }
    watchChildren()
    const children = new MutationObserver(watchChildren)
    children.observe(el, { childList: true })
    const marks = new MutationObserver(() => {
      setScrolling(el.hasAttribute(SCROLLING_ATTR))
      setOver(el.hasAttribute(BAR_OVER_ATTR))
    })
    marks.observe(el, { attributeFilter: [SCROLLING_ATTR, BAR_OVER_ATTR] })
    return () => {
      el.removeEventListener('scroll', measure)
      sizes.disconnect()
      children.disconnect()
      marks.disconnect()
      cancelAnimationFrame(frame.current)
    }
  }, [scrollRef, measure])

  const drawn = thumb !== null
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !drawn || !lane.current) return
    return registerBarLane(el, lane.current)
  }, [scrollRef, drawn])

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current
    if (!el || !thumb || e.button !== 0) return
    e.preventDefault()
    onDrag?.()
    const startY = e.clientY
    const startTop = el.scrollTop
    const ratio = (el.scrollHeight - el.clientHeight) / Math.max(1, el.clientHeight - thumb.height)
    const target = e.currentTarget
    target.setPointerCapture(e.pointerId)
    setDragging(true)
    const move = (ev: PointerEvent) => {
      onDrag?.()
      el.scrollTop = startTop + (ev.clientY - startY) * ratio
    }
    const up = () => {
      setDragging(false)
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
      target.removeEventListener('pointercancel', up)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
    target.addEventListener('pointercancel', up)
  }

  if (!thumb) return null
  return (
    <div
      ref={lane}
      aria-hidden
      data-bar-lane
      className={`group absolute right-0 z-10 flex w-2.5 justify-center transition-opacity duration-150 ${over || scrolling || dragging ? 'opacity-100' : 'opacity-0'}`}
      style={{ top: thumb.top, height: thumb.height }}
      onPointerDown={onPointerDown}
      data-testid={testId}
      data-shown={over || scrolling || dragging || undefined}
    >
      <div
        className={`h-full rounded-full transition-[width,background-color] duration-150 ${
          dragging
            ? 'w-1.5 bg-scrollbar-thumb-hover'
            : 'w-1 bg-scrollbar-thumb group-hover:w-1.5 group-hover:bg-scrollbar-thumb-hover'
        }`}
      />
    </div>
  )
}
