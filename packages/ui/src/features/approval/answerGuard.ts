import { useLayoutEffect, useState } from 'react'
import type { SettledHere } from '../../store/settledHere.js'
import { useStore } from '../../store/store.js'

export const SETTLE_MS = 500

const onceDrawn = (then: () => void): (() => void) => {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(then)
  })
  return () => cancelAnimationFrame(frame)
}

export function answerGuard(counted: SettledHere | null = null, drawn: typeof onceDrawn = onceDrawn) {
  let scope = ''
  let shown: string | null = null
  let replacementDrawnAt = -Infinity
  let forget = () => {}
  return {
    shows(now: string, current: string | null, settled: SettledHere | null = null, here: readonly string[] = []): void {
      if (now !== scope) {
        scope = now
        shown = null
        forget()
        replacementDrawnAt = -Infinity
      }
      if (current === shown) return
      if (settled !== counted && settled?.id === shown) {
        counted = settled
        shown = null
      }
      if (current === null) return
      forget()
      const replaced = shown !== null && !here.includes(shown)
      replacementDrawnAt = replaced ? Infinity : -Infinity
      if (replaced)
        forget = drawn(() => {
          replacementDrawnAt = performance.now()
        })
      shown = current
    },
    waits: (pressedAt: number): boolean => pressedAt - replacementDrawnAt < SETTLE_MS,
  }
}

export function useAnswerGuard(scope: string, current: string | null, here?: readonly string[]): (pressedAt: number) => boolean {
  const [guard] = useState(() => answerGuard(useStore.getState().settledHere))
  const settled = useStore((s) => s.settledHere)
  useLayoutEffect(() => guard.shows(scope, current, settled, here))
  return guard.waits
}
