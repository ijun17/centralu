import { useLayoutEffect, useState } from 'react'
import type { SettledHere } from '../../store/settledHere.js'
import { useStore } from '../../store/store.js'

export const SETTLE_MS = 500

export function answerGuard(counted: SettledHere | null = null) {
  let scope = ''
  let shown: string | null = null
  let replacedAt = -Infinity
  return {
    shows(now: string, current: string | null, settled: SettledHere | null = null, here: readonly string[] = []): void {
      if (now !== scope) {
        scope = now
        shown = null
        replacedAt = -Infinity
      }
      if (current === shown) return
      if (settled !== counted && settled?.id === shown) {
        counted = settled
        shown = null
      }
      if (current === null) return
      replacedAt = shown === null || here.includes(shown) ? -Infinity : performance.now()
      shown = current
    },
    waits: (): boolean => performance.now() - replacedAt < SETTLE_MS,
  }
}

export function useAnswerGuard(scope: string, current: string | null, here?: readonly string[]): () => boolean {
  const [guard] = useState(() => answerGuard(useStore.getState().settledHere))
  const settled = useStore((s) => s.settledHere)
  useLayoutEffect(() => guard.shows(scope, current, settled, here))
  return guard.waits
}
