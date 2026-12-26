import type { Interruption, InterruptionReason, SessionState } from './entities.js'
import { cardOrTurn, needsAnswer, type CardFacts } from './session-state.js'

export type TurnStop =
  | { kind: 'wait'; interruption: Interruption }
  | { kind: 'stopped'; reason: Exclude<InterruptionReason, 'reconnecting'>; resetAt?: number; gaveUpAfter?: number; undelivered?: true; error: boolean }
  | { kind: 'error' }

export const waitStands = (i: Interruption | null | undefined): boolean =>
  !!i?.autoContinue && (i.reason === 'network' || (i.reason === 'limit' && i.autoContinue.at !== undefined))

export function turnStop(s: CardFacts & { state: SessionState; interruption?: Interruption | null }): TurnStop | null {
  if (cardOrTurn(s) !== null) return null
  const error = s.state === 'error'
  const i = s.interruption
  if (i && i.reason !== 'reconnecting') {
    if (waitStands(i)) return { kind: 'wait', interruption: i }
    return {
      kind: 'stopped',
      reason: i.reason,
      ...(i.reason === 'limit' && i.resetAt !== undefined ? { resetAt: i.resetAt } : {}),
      ...(i.gaveUpAfter !== undefined ? { gaveUpAfter: i.gaveUpAfter } : {}),
      ...(i.undelivered ? { undelivered: true } : {}),
      error,
    }
  }
  return error ? { kind: 'error' } : null
}

export const isLossAlone = (stop: Pick<Interruption, 'reason' | 'undelivered'>): boolean => !!stop.undelivered && stop.reason === 'interrupted'

export const continuable = (stop: TurnStop | null): boolean => stop?.kind === 'wait' || (stop?.kind === 'stopped' && !isLossAlone(stop))

type Stopped = CardFacts & { interruption?: Interruption | null }

export const unseenStop = (s: Stopped): boolean => !!s.interruption && !s.interruption.seen && cardOrTurn(s) === null

export const unseenLoss = (i: Interruption | null | undefined): boolean => !!i?.undelivered && !i.seen

export function lossWithoutStop(i: Interruption | null | undefined, at = i?.at): Interruption | null {
  if (!i || at === undefined || !unseenLoss(i)) return null
  return isLossAlone(i) && at === i.at ? i : { reason: 'interrupted', at, undelivered: true }
}

export type StopMark = { seq: number; at?: number }

export function stopSeen(s: Stopped & { lastSeq: number }, { seq, at }: StopMark): Interruption | null {
  const i = s.interruption
  return i && (at === undefined ? unseenStop(s) && seq >= s.lastSeq : at === i.at && (unseenStop(s) || unseenLoss(i))) ? { ...i, seen: true } : null
}

export const inInbox = (s: Stopped): boolean =>
  needsAnswer(s) || s.interruption?.reason === 'reconnecting' || unseenStop(s) || (s.state === 'error' && !s.interruption)

type ReadNumbered = Stopped & { lastSeq: number; lastReadSeq?: number }

export const readNumberOf = (s: ReadNumbered): number => (unseenStop(s) || unseenLoss(s.interruption) ? s.lastSeq - 1 : s.lastSeq)

export function stopOfReadNumbered(s: ReadNumbered): Interruption | null {
  const i = s.interruption ?? null
  return s.lastReadSeq === undefined ? i : (stopSeen(s, { seq: s.lastReadSeq }) ?? i)
}
