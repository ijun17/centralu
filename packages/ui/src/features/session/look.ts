import { needsAnswer } from '@cc/core'
import type { Interruption, SessionState } from '@cc/protocol/client'

export type SessionLook = 'idle' | 'answering' | 'stopped' | 'waiting'

export function lookOf(s: {
  state: SessionState
  interruption?: Interruption | null
  openQuestions?: number
  unread?: boolean
}): SessionLook {
  if (needsAnswer({ state: s.state, pendingQuestions: { length: s.openQuestions ?? 0 } })) return 'waiting'
  if (s.state === 'working') return 'answering'
  if (s.state === 'error' || s.state === 'limited' || (s.interruption && (s.unread ?? true))) return 'stopped'
  return 'idle'
}
