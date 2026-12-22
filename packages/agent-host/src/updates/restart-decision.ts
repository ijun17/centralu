import { runsOlderCli, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import type { SessionIdle } from '../idle.js'

export const MAY_SETTLE: ReadonlySet<NormalizedEvent['type']> = new Set([
  'agent_version',
  'state_change',
  'turn_complete',
  'background_tasks',
  'approval_resolved',
  'question_resolved',
  'limit_reached',
  'error',
  'session_created',
])

export type RestartDecision =
  | { restart: true }
  | { restart: false; why: 'not_live' | 'current' | 'queued' | 'recent' | 'restarting' | Extract<SessionIdle, { idle: false }>['reason'] }

export function restartDecision(input: {
  session: Pick<SessionInfo, 'live' | 'agentVersion'>
  installed: string | null | undefined
  idle: SessionIdle
  queued: boolean
  quietFor: number
  quietMs: number
}): RestartDecision {
  if (!input.session.live) return { restart: false, why: 'not_live' }
  if (!runsOlderCli(input.session.agentVersion, input.installed)) return { restart: false, why: 'current' }
  if (!input.idle.idle) return { restart: false, why: input.idle.reason }
  if (input.queued) return { restart: false, why: 'queued' }
  if (input.quietFor < input.quietMs) return { restart: false, why: 'recent' }
  return { restart: true }
}
