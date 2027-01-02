import { failureExcerpt, isLossAlone, lossWithoutStop, unseenLoss, type BackgroundTask, type Interruption, type NormalizedEvent } from '@cc/protocol'
import { INTERRUPTED_BY_TOOL } from '../adapters/contract.js'
import { toolResultEvent } from '../adapters/tool-result.js'
import { usageLimitOf } from '../adapters/usage-limit.js'
import { isNetworkFailure } from './error-kind.js'

export const cutCalls = (sessionId: string, open: readonly string[], goOn: readonly BackgroundTask[]): NormalizedEvent[] =>
  open
    .filter((callId) => !goOn.some((t) => t.status === 'running' && t.parentCallId === callId))
    .map((callId) => ({ ...toolResultEvent(sessionId, callId, false, '', 'cut off before it finished'), cut: true }))

export function interruptionAfter(
  e: NormalizedEvent,
  now: number,
  endedTurn: boolean,
  session: { limit?: SessionLimit | null; interruption?: Interruption | null } = {},
): Interruption | null | undefined {
  const limit = session.limit ?? undefined
  switch (e.type) {
    case 'error':
      if (!endedTurn) return raisedAgain(session.interruption, e.error.data, now)
      if (e.error.code === 'adapter_crashed') return lossWithoutStop(session.interruption, now)
      if (e.error.code === 'not_logged_in') return { reason: 'sign_in', at: now, detail: failureExcerpt(e.error.message) }
      if (isNetworkFailure(e.error.message)) return { reason: 'network', at: now, detail: failureExcerpt(e.error.message) }
      return usageLimitOf(e.error.data) ? { reason: 'limit', at: now, detail: failureExcerpt(e.error.message), ...resetOf(e, limit) } : lossWithoutStop(session.interruption, now)
    case 'limit_reached': {
      if (endedTurn) return { reason: 'limit', at: now, ...resetOf(e, limit) }
      const current = session.interruption
      if (current?.reason !== 'limit') return undefined
      if (e.credits) return withoutReset(current)
      const resetAt = limitReset(e, limit)
      return resetAt !== undefined && resetAt !== current.resetAt ? { ...current, resetAt } : undefined
    }
    case 'notice':
      if (!e.closed) return undefined
      return { ...unseenFrom(now, { reason: 'interrupted', at: now, ...(session.interruption?.reason === 'reconnecting' ? null : session.interruption) }), undelivered: true }
    case 'turn_complete':
      return null
    case 'state_change':
      if (e.state === 'working') return null
      if (e.state === 'waiting_input' && e.reason === INTERRUPTED_BY_TOOL) return { reason: 'interrupted', at: now }
      if (e.state === 'waiting_input' && (e.reason === 'interrupted' || e.reason === PROCESS_CLOSED)) return null
      return undefined
    default:
      return undefined
  }
}

const withoutReset = ({ resetAt, ...stop }: Interruption): Interruption | undefined => (resetAt === undefined ? undefined : stop)

function raisedAgain(standing: Interruption | null | undefined, error: unknown, now: number): Interruption | null | undefined {
  const itsOwnError = standing?.reason === 'limit' ? usageLimitOf(error) : null
  if (!standing || itsOwnError) return standing && itsOwnError?.credits ? withoutReset(standing) : undefined
  return isLossAlone(standing) ? lossWithoutStop(standing, now) : unseenFrom(now, standing)
}

export const overLoss = <T extends Interruption | null | undefined>(standing: Interruption | null | undefined, stop: T): T | Interruption | null =>
  stop === null ? lossWithoutStop(standing) : stop && unseenLoss(standing) ? { ...stop, undelivered: true } : stop

export function unseenFrom(now: number, { seen, undelivered, ...stop }: Interruption): Interruption {
  return { ...stop, at: now, ...(undelivered && !seen ? { undelivered } : {}) }
}

export function limitSaid(e: NormalizedEvent, limit: SessionLimit | null | undefined): SessionLimit {
  if (e.type === 'limit_reached') return e
  const said = e.type === 'error' ? usageLimitOf(e.error.data) : null
  return { resumeAt: limit?.resumeAt ?? said?.resumeAt, credits: limit?.credits ?? said?.credits }
}

function limitReset(e: NormalizedEvent, limit: SessionLimit | undefined): number | undefined {
  const { resumeAt, credits } = limitSaid(e, limit)
  const said = credits ? NaN : Date.parse(resumeAt ?? '')
  return Number.isFinite(said) ? said : undefined
}

type SessionLimit = { resumeAt?: string | undefined; credits?: boolean | undefined }

const resetOf = (e: NormalizedEvent, limit: SessionLimit | undefined): { resetAt?: number } => {
  const resetAt = limitReset(e, limit)
  return resetAt === undefined ? {} : { resetAt }
}

export const RECONNECTING_FLAG_MS = 5 * 60_000

export type StopCause = 'network' | 'limit' | 'sign_in'

export const continuedCause = (i: Interruption | null | undefined): StopCause | null =>
  i?.reason === 'network' || i?.reason === 'limit' || i?.reason === 'sign_in' ? i.reason : null

export type StopWhy = 'stopped' | 'error' | 'limit' | 'network' | 'sign_in' | 'interrupted' | 'quit' | 'shutdown' | 'uncontinued' | 'no_start'

export const PROCESS_CLOSED = 'process_closed'

export function stopOf(e: NormalizedEvent, interruption: Interruption | null | undefined, pressed: boolean): StopWhy | null {
  switch (e.type) {
    case 'error':
      return continuedCause(interruption) ?? 'error'
    case 'limit_reached':
      return 'limit'
    case 'state_change':
      if (e.state !== 'waiting_input') return null
      return e.reason === INTERRUPTED_BY_TOOL ? 'interrupted' : pressed || e.reason === 'interrupted' ? 'stopped' : null
    default:
      return null
  }
}

export const wentWithItsProcess = (i: Interruption | null | undefined): boolean => i?.reason === 'quit' || i?.reason === 'shutdown'

export const heldToContinue = (i: Interruption | null | undefined): boolean => !!i?.autoContinue

export const UPDATE_CONTINUE_LINE = 'Centralu was updated during this turn, which stopped it; Centralu continued it on the new version.'

export const UPDATE_TASKS_LINE = 'Centralu was updated, which stopped background work of this session; Centralu told the agent so it can start again what it needs.'
