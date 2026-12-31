import { useEffect, useRef, type DependencyList } from 'react'

export type OnReturn = 'late' | 'always'

export function createVisibleTicker(env: { hidden: () => boolean; now: () => number }, everyMs: number, onReturn: OnReturn, run: (tick: boolean) => void) {
  let last = env.now()
  const ask = () => {
    last = env.now()
    run(false)
  }
  return {
    ask,
    tick: () => {
      if (!env.hidden()) run(true)
    },
    back: () => {
      if (env.hidden()) return
      if (onReturn === 'always' || env.now() - last >= everyMs) ask()
    },
  }
}

export function useWhileVisible(
  fn: (live: () => boolean, tick: boolean) => void,
  everyMs: number,
  { immediate = false, onReturn = 'late', onFocus = false, enabled = true }: { immediate?: boolean; onReturn?: OnReturn; onFocus?: boolean; enabled?: boolean } = {},
  restartOn: DependencyList = [],
): void {
  const latest = useRef(fn)
  latest.current = fn
  useEffect(() => {
    if (!enabled) return
    let live = true
    const ticker = createVisibleTicker({ hidden: () => document.hidden, now: () => Date.now() }, everyMs, onReturn, (tick) => latest.current(() => live, tick))
    if (immediate) ticker.ask()
    const timer = setInterval(ticker.tick, everyMs)
    document.addEventListener('visibilitychange', ticker.back)
    if (onFocus) window.addEventListener('focus', ticker.back)
    return () => {
      live = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', ticker.back)
      window.removeEventListener('focus', ticker.back)
    }
  }, [enabled, everyMs, immediate, onReturn, onFocus, ...restartOn])
}
