import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store/store.js'

const GUST_MS = 1100

export function Gust() {
  const at = useStore((s) => s.completion?.at ?? null)
  const [blowing, setBlowing] = useState<number | null>(null)
  const blown = useRef<number | null>(null)

  useEffect(() => {
    if (at === null || blown.current === at) return
    blown.current = at
    setBlowing(at)
    const t = setTimeout(() => setBlowing(null), GUST_MS)
    return () => clearTimeout(t)
  }, [at])

  if (blowing === null) return null
  return (
    <div
      className="pointer-events-none fixed inset-0 z-50 overflow-hidden"
      data-testid="gust"
      aria-hidden
    >
      <div key={blowing} className="cc-gust" />
    </div>
  )
}
