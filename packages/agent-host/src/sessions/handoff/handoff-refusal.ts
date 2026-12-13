import type { ToolName } from '@cc/protocol'

export type HandoffRefused =
  | { why: 'self' | 'remote' | 'withdrawn' }
  | { why: 'unknown'; id: string; hint: string }
  | { why: 'running' | 'notOrdinary' | 'worktree' | 'background' | 'denied' | 'gone' | 'presetChanged'; name: string }
  | { why: 'midTurn'; sessionId: string; name: string; busy: string }
  | { why: 'failed'; error: string }

export type HandoffResult =
  | { ok: false; refused: HandoffRefused }
  | { ok: true; sessionId: string; sessionName: string; tool: ToolName; from: string; path: string }

export function loggedHandoffRefusal(callerId: string, targetId: string, refused: HandoffRefused): HandoffResult & { ok: false } {
  console.error(`[agent-host] handoff_session by ${callerId.slice(0, 8)} of ${targetId.slice(0, 8)} refused: ${JSON.stringify(refused)}`)
  return { ok: false, refused }
}
