import type { ToolName } from '@cc/protocol'
import type { AcrossFact } from '../../kernel/across-fact.js'

export type HandoffRefused =
  | { why: 'self' }
  | { why: 'unknown'; id: string; hint: string }
  | { why: 'running' | 'notOrdinary' | 'background' | 'gone'; name: string }
  | { why: 'midTurn'; sessionId: string; name: string; busy: string }
  | { why: 'failed'; error: string }
  | { why: 'across'; said: AcrossFact }

export type HandoffResult =
  | { ok: false; refused: HandoffRefused }
  | { ok: true; sessionId: string; sessionName: string; tool: ToolName; from: string; path?: string; unsent?: AcrossFact }

export function loggedHandoffRefusal(callerId: string | null, targetId: string, refused: HandoffRefused): HandoffResult & { ok: false } {
  console.error(`[agent-host] handoff_session by ${callerId?.slice(0, 8) ?? 'the hub'} of ${targetId.slice(0, 8)} refused: ${JSON.stringify(refused)}`)
  return { ok: false, refused }
}
