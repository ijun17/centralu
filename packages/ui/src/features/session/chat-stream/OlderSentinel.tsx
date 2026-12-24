import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { useStore } from '../../../store/store.js'
import { Button } from '../../../components/Button.jsx'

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
  const more = useStore((s) => inGap || (s.history[sessionId]?.more ?? false))
  const loading = useStore((s) => s.history[sessionId]?.loading ?? false)
  const failed = useStore((s) => s.history[sessionId]?.failed ?? false)
  const ref = useRef<HTMLDivElement>(null)
  const loadNow = useRef(load)
  loadNow.current = load

  useEffect(() => {
    const el = ref.current
    const scroller = scrollRef.current
    if (!el || !scroller || !more || loading) return
    const loadNear = () => {
      const line = el.getBoundingClientRect()
      const view = scroller.getBoundingClientRect()
      if (line.bottom > view.top - NEAR_PX && line.top < view.bottom + NEAR_PX) void loadNow.current(inGap)
    }
    const io = new IntersectionObserver(loadNear, { root: scroller, rootMargin: `${NEAR_PX}px 0px` })
    if (!failed) io.observe(el)
    scroller.addEventListener('scroll', loadNear, { passive: true })
    return () => {
      io.disconnect()
      scroller.removeEventListener('scroll', loadNear)
    }
  }, [sessionId, more, loading, failed, inGap, scrollRef])

  if (!more) return null
  return (
    <div ref={ref} className="flex items-center justify-center gap-3 py-2 text-2xs text-ink-faint" data-testid={inGap ? 'load-between' : 'load-older'}>
      {inGap && <span>Some messages are not loaded</span>}
      <Button size="xs" className="readout" onClick={() => void load(inGap)} busy={loading} busyText={inGap ? 'Loading messages…' : 'Loading earlier messages…'}>
        {inGap ? 'Load messages' : 'Load earlier messages'}
      </Button>
    </div>
  )
}
