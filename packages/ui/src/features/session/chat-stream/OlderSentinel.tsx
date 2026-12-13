import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { useStore } from '../../../store/store.js'
import { Button } from '../../../components/Button.jsx'

export function OlderSentinel({
  sessionId,
  scrollRef,
}: {
  sessionId: string
  scrollRef: RefObject<HTMLDivElement | null>
}) {
  const info = useStore((s) => s.history[sessionId])
  const loadOlder = useStore((s) => s.loadOlder)
  const ref = useRef<HTMLDivElement>(null)
  const more = info?.more ?? false
  const loading = info?.loading ?? false

  useEffect(() => {
    const el = ref.current
    const scroller = scrollRef.current
    if (!el || !scroller || !more) return

    let firing = false
    const fire = () => {
      if (firing || loading) return
      firing = true
      const before = scroller.scrollHeight
      void loadOlder(sessionId).then(() => {
        requestAnimationFrame(() => {
          const grew = scroller.scrollHeight - before
          if (grew > 0) scroller.scrollTop += grew
          firing = false
        })
      })
    }

    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) fire()
      },
      { root: scroller, rootMargin: '200px 0px 0px 0px' },
    )
    io.observe(el)
    const onScroll = () => {
      if (scroller.scrollTop < 300) fire()
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      io.disconnect()
      scroller.removeEventListener('scroll', onScroll)
    }
  }, [sessionId, more, loading, loadOlder, scrollRef])

  if (!more) return null
  return (
    <div ref={ref} className="flex justify-center py-2" data-testid="load-older">
      <Button
        variant="subtle"
        size="xs"
        className="readout"
        onClick={() => void loadOlder(sessionId)}
        busy={loading}
        busyText="Loading earlier messages…"
      >
        Load earlier messages
      </Button>
    </div>
  )
}
