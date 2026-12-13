import { type Interruption, type NormalizedEvent } from '@cc/protocol'
import { INTERRUPTED_BY_TOOL } from '../adapters/contract.js'
import { failureSentence, isNetworkFailure, isPlanLimit, planLimitResetAt } from './error-kind.js'

export function interruptionAfter(
  e: NormalizedEvent,
  now: number,
  endedTurn: boolean,
  session: { limit?: SessionLimit | null; interruption?: Interruption | null } = {},
): Interruption | null | undefined {
  const limit = session.limit ?? undefined
  switch (e.type) {
    case 'error':
      if (!e.sessionId || !endedTurn || e.error.code === 'adapter_crashed') return undefined
      if (isNetworkFailure(e.error.message)) return { reason: 'network', at: now, detail: failureSentence(e.error.message).slice(0, 600) }
      return isPlanLimit(e.error.message) ? { reason: 'limit', at: now, detail: failureSentence(e.error.message).slice(0, 600), ...resetOf(e, limit, now) } : null
    case 'limit_reached': {
      if (!e.sessionId) return undefined
      if (endedTurn) return { reason: 'limit', at: now, ...resetOf(e, limit, now) }
      const current = session.interruption
      if (current?.reason !== 'limit') return undefined
      if (e.credits && current.resetAt !== undefined) {
        const { resetAt: _, ...stop } = current
        return stop
      }
      const resetAt = limitReset(e, limit, now)
      return resetAt !== undefined && resetAt !== current.resetAt ? { ...current, resetAt } : undefined
    }
    case 'turn_complete':
      return null
    case 'state_change':
      if (e.state === 'working') return null
      if (e.state === 'waiting_input' && e.reason === INTERRUPTED_BY_TOOL) return { reason: 'interrupted', at: now }
      if (e.state === 'waiting_input' && e.reason === 'interrupted') return null
      return undefined
    default:
      return undefined
  }
}

function limitReset(e: NormalizedEvent, limit: SessionLimit | undefined, now: number): number | undefined {
  if (e.type === 'limit_reached' ? e.credits : limit?.credits) return undefined
  const said = Date.parse((e.type === 'limit_reached' ? e.resumeAt : limit?.resumeAt) ?? '')
  if (Number.isFinite(said)) return said
  return e.type === 'error' ? planLimitResetAt(e.error.message, now) : undefined
}

type SessionLimit = { resumeAt?: string; credits?: boolean }

const resetOf = (e: NormalizedEvent, limit: SessionLimit | undefined, now: number): { resetAt?: number } => {
  const resetAt = limitReset(e, limit, now)
  return resetAt === undefined ? {} : { resetAt }
}

export const RECONNECTING_FLAG_MS = 5 * 60_000

export type StopWhy = 'stopped' | 'error' | 'limit' | 'network' | 'interrupted' | 'quit' | 'shutdown' | 'uncontinued'

export function stopOf(e: NormalizedEvent, interruption: Interruption | null | undefined): StopWhy | null {
  switch (e.type) {
    case 'error':
      return interruption?.reason === 'network' ? 'network' : interruption?.reason === 'limit' ? 'limit' : 'error'
    case 'limit_reached':
      return 'limit'
    case 'state_change':
      if (e.state !== 'waiting_input') return null
      return e.reason === INTERRUPTED_BY_TOOL ? 'interrupted' : e.reason === 'interrupted' ? 'stopped' : null
    default:
      return null
  }
}

export const wentWithItsProcess = (i: Interruption | null | undefined): boolean => i?.reason === 'quit' || i?.reason === 'shutdown'

export const heldToContinue = (i: Interruption | null | undefined): boolean => !!i?.autoContinue

export const UPDATE_CONTINUE_LINE = 'Centralu was updated during this turn, which stopped it; Centralu continued it on the new version.'

export const UPDATE_TASKS_LINE = 'Centralu was updated, which stopped background work of this session; Centralu told the agent so it can start again what it needs.'
