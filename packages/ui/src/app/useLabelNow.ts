import { useCallback, useEffect, useState } from 'react'
import { LabelClock, nextResetTick, watchLabelVisibility, type NextLabelTick } from './labelClock.js'

const clock = new LabelClock()
let mounted = 0
let disconnect: (() => void) | null = null

function connect(): () => void {
  if (mounted++ === 0) {
    disconnect = watchLabelVisibility(clock, document)
  }
  return () => {
    if (--mounted === 0) {
      disconnect?.()
      disconnect = null
    }
  }
}

export function useLabelNow(next: NextLabelTick | null): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!next) return
    const detach = connect()
    const unsubscribe = clock.subscribe(next, setNow)
    return () => {
      unsubscribe()
      detach()
    }
  }, [next])
  return now
}

export function useNowUntil(at: number | undefined): number {
  const next = useCallback((now: number) => nextResetTick(at ?? NaN, now), [at])
  return useLabelNow(at !== undefined && Number.isFinite(at) ? next : null)
}
