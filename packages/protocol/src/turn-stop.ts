import type { Interruption, InterruptionReason, SessionState } from './entities.js'
import { isInTurn, needsAnswer, type CardFacts } from './session-state.js'

export type TurnStop =
  | { kind: 'wait'; interruption: Interruption }
  | { kind: 'stopped'; reason: Exclude<InterruptionReason, 'reconnecting'>; resetAt?: number; gaveUpAfter?: number; error: boolean }
  | { kind: 'error' }

export const waitStands = (i: Interruption | null | undefined): boolean =>
  !!i?.autoContinue && (i.reason === 'network' || (i.reason === 'limit' && i.autoContinue.at !== undefined))

export function turnStop(s: { state: SessionState; interruption?: Interruption | null }): TurnStop | null {
  if (isInTurn(s.state)) return null
  const error = s.state === 'error'
  const i = s.interruption
  if (i && i.reason !== 'reconnecting') {
    if (waitStands(i)) return { kind: 'wait', interruption: i }
    return {
      kind: 'stopped',
      reason: i.reason,
      ...(i.reason === 'limit' && i.resetAt !== undefined ? { resetAt: i.resetAt } : {}),
      ...(i.gaveUpAfter !== undefined ? { gaveUpAfter: i.gaveUpAfter } : {}),
      error,
    }
  }
  return error ? { kind: 'error' } : null
}

export function inboxListing(s: CardFacts & { state: SessionState; interruption?: Interruption | null }): 'always' | 'unread' | 'never' {
  if (s.interruption?.reason === 'reconnecting' || needsAnswer(s)) return 'always'
  if (s.interruption && !isInTurn(s.state)) return 'unread'
  return s.state === 'error' ? 'always' : 'never'
}
