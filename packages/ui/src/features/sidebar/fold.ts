import { pausedOnBackground, type BackgroundTask, type Interruption, type SessionState } from '@cc/protocol/client'
import { isListedWaiting, listedState, type ReadTracked } from '@cc/core'

export const FOLD_SUMMARY_STATES = ['waiting_approval', 'error', 'waiting_input', 'working', 'background'] as const

export type FoldSummaryState = (typeof FOLD_SUMMARY_STATES)[number]

export function foldSummary(
  sessions: readonly ({ state: SessionState; pendingQuestions: readonly unknown[]; interruption?: Interruption | null; backgroundTasks?: readonly BackgroundTask[] } & ReadTracked)[],
): { state: FoldSummaryState; count: number }[] {
  const counts = new Map<SessionState | 'background', number>()
  for (const raw of sessions) {
    const s = { ...raw, state: listedState(raw) }
    const stopped = !!s.interruption && isListedWaiting(s)
    const paused = !stopped && pausedOnBackground(s)
    if (s.state === 'waiting_input' && !stopped && !paused) continue
    const counted = stopped ? 'error' : paused ? 'background' : s.state
    counts.set(counted, (counts.get(counted) ?? 0) + 1)
  }
  return FOLD_SUMMARY_STATES.flatMap((state) => {
    const count = counts.get(state) ?? 0
    return count > 0 ? [{ state, count }] : []
  })
}
