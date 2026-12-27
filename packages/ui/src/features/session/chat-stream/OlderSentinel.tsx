import { useEffect, useRef, type RefObject } from 'react'
import { missingAt } from '../../../store/historyGap.js'
import { useStore } from '../../../store/store.js'
import { LoadLine } from './LoadLine.jsx'

const NEAR_PX = 200

export function OlderSentinel({
  sessionId,
  scrollRef,
  load,
  inGap = false,
}: {
  sessionId: string
  scrollRef: RefObject<HTMLDivElement | null>
  load: (inGap: boolean) => Promise<void>
  inGap?: boolean
}) {
  const more = useStore((s) => inGap || !!missingAt(s, sessionId, 'top'))
  const ref = useRef<HTMLDivElement>(null)
  const loadNow = useRef(load)
  loadNow.current = load
  const place = inGap ? 'gap' : 'top'

  useEffect(() => {
    const el = ref.current
    const scroller = scrollRef.current
    if (!el || !scroller || !more) return
    let leave: (() => void) | null = null
    const look = () => {
      const line = el.getBoundingClientRect()
      const view = scroller.getBoundingClientRect()
      const near = line.bottom > view.top - NEAR_PX && line.top < view.bottom + NEAR_PX
      if (near) leave ??= useStore.getState().keepFilled(sessionId, place, () => loadNow.current(inGap))
      else {
        leave?.()
        leave = null
      }
    }
    const io = new IntersectionObserver(look, { root: scroller, rootMargin: `${NEAR_PX}px 0px` })
    io.observe(el)
    scroller.addEventListener('scroll', look, { passive: true })
    return () => {
      io.disconnect()
      scroller.removeEventListener('scroll', look)
      leave?.()
    }
  }, [sessionId, more, place, inGap, scrollRef])

  return more ? <LoadLine ref={ref} sessionId={sessionId} place={place} /> : null
}
