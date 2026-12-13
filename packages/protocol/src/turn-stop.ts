import type { Interruption, InterruptionReason, SessionState } from './entities.js'
import { isInTurn, isWaiting } from './session-state.js'
import type { TurnBy } from './turn-who.js'

export type { TurnBy }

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

export function inboxListing(s: { state: SessionState; interruption?: Interruption | null; turnBy?: TurnBy | null }): 'always' | 'unread' | 'never' {
  if (s.interruption?.reason === 'reconnecting') return 'always'
  if (s.interruption && (s.state === 'idle' || s.state === 'limited')) return 'unread'
  if (s.state === 'waiting_input' && !s.interruption && s.turnBy === 'agentMail') return 'never'
  if (s.state === 'waiting_input') return 'unread'
  return isWaiting(s.state) ? 'always' : 'never'
}
