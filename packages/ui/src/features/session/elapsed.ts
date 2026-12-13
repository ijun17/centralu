import { useCallback, useEffect, useState, type RefObject } from 'react'
import { formatDuration } from '../../app/format.js'
import { useLabelNow } from '../../app/useLabelNow.js'

const STEPS: readonly { below: number; step: number }[] = [
  { below: 10, step: 1 },
  { below: 60, step: 5 },
  { below: 600, step: 10 },
  { below: 86400, step: 60 },
  { below: Infinity, step: 3600 },
]

function elapsedStep(seconds: number): number {
  return STEPS.find((s) => seconds < s.below)!.step
}

export function formatElapsed(seconds: number): string {
  const step = elapsedStep(seconds)
  const shown = Math.floor(seconds / step) * step
  return shown === 0 ? '0s' : formatDuration(shown * 1000)
}

export function nextElapsedTick(startedAt: number, now: number, coarse = false): number {
  const elapsed = Math.max(0, now - startedAt)
  const seconds = Math.floor(elapsed / 1000)
  const step = Math.max(coarse ? 60 : 0, elapsedStep(seconds)) * 1000
  return step - elapsed % step
}

export function useElapsedNow(startedAt: number | null, target: RefObject<Element | null>): number {
  const [offscreen, setOffscreen] = useState(false)
  useEffect(() => {
    const el = target.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => {
      const last = entries[entries.length - 1]
      if (last) setOffscreen(!last.isIntersecting)
    })
    io.observe(el)
    return () => io.disconnect()
  }, [target])
  const next = useCallback(
    (now: number) => startedAt === null ? null : nextElapsedTick(startedAt, now, offscreen),
    [startedAt, offscreen],
  )
  return useLabelNow(startedAt === null ? null : next)
}
