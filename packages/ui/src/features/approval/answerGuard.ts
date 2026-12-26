import { useLayoutEffect, useState } from 'react'
import { drawnWait } from '../../app/drawnWait.js'
import type { SettledHere } from '../../store/settledHere.js'
import { useStore } from '../../store/store.js'

export function answerGuard(counted: SettledHere | null = null, drawn?: Parameters<typeof drawnWait>[0]) {
  const wait = drawnWait(drawn)
  let scope = ''
  let shown: string | null = null
  return {
    shows(now: string, current: string | null, settled: SettledHere | null = null, here: readonly string[] = []): void {
      if (now !== scope) {
        scope = now
        shown = null
        wait.end()
      }
      if (current === shown) return
      if (settled !== counted && settled?.id === shown) {
        counted = settled
        shown = null
      }
      if (current === null) return
      if (shown !== null && !here.includes(shown)) wait.begin()
      else wait.end()
      shown = current
    },
    waits: wait.waits,
  }
}

export function useAnswerGuard(scope: string, current: string | null, here?: readonly string[]): (pressedAt: number) => boolean {
  const [guard] = useState(() => answerGuard(useStore.getState().settledHere))
  const settled = useStore((s) => s.settledHere)
  useLayoutEffect(() => guard.shows(scope, current, settled, here))
  return guard.waits
}
