import { useEffect, useRef, type Ref, type RefObject } from 'react'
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
  if (inGap) return <GapLine ref={ref} loading={loading} failed={failed} onLoad={() => void load(true)} />
  return (
    <div ref={ref} className="flex justify-center py-2" data-testid="load-older">
      <Button size="xs" className="readout" onClick={() => void load(false)} busy={loading} busyText="Loading earlier messages…">
        Load earlier messages
      </Button>
    </div>
  )
}

const ONE_BUTTON_HIGH = 'min-h-[calc(1lh+1rem+2px)]'

export function GapLine({ ref, loading, failed, onLoad }: { ref?: Ref<HTMLDivElement>; loading: boolean; failed: boolean; onLoad: () => void }) {
  return (
    <div ref={ref} role="status" className={`flex items-center justify-center py-2 text-2xs text-ink-faint ${ONE_BUTTON_HIGH}`} data-testid="load-between">
      {loading ? (
        <span key="loading" className="cc-fade">Loading messages…</span>
      ) : failed ? (
        <span key="failed" className="cc-fade flex items-center gap-3">
          Some messages are not loaded
          <Button size="xs" className="readout" onClick={onLoad}>
            Load messages
          </Button>
        </span>
      ) : null}
    </div>
  )
}
