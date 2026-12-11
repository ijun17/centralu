import type { ToolName } from '@cc/protocol'

/**
 * Why a handoff was refused, which the tool words: the caller itself, a linked machine's session, no such session (`hint`: the
 * stale-id hint), one already being handed off, not an ordinary session, in a worktree, background work, a turn running (`busy`: the card it
 * waits on, question or approval, or its state), the person's no or a withdrawn card, gone meanwhile, the caller left
 * auto, the presets changed before the successor, or a failure's own words
 */
export type HandoffRefused =
  | { why: 'self' | 'remote' | 'withdrawn' }
  | { why: 'unknown'; id: string; hint: string }
  | { why: 'running' | 'notOrdinary' | 'worktree' | 'background' | 'denied' | 'gone' | 'presetChanged'; name: string }
  | { why: 'midTurn'; sessionId: string; name: string; busy: string }
  | { why: 'failed'; error: string }

/** What handoff_session answers (#694): refused, or done (the successor is `sessionId`, named as the original `from`) */
export type HandoffResult =
  | { ok: false; refused: HandoffRefused }
  | { ok: true; sessionId: string; sessionName: string; tool: ToolName; from: string; path: string }

/** A handoff's refusal, logged with who asked and for which session */
export function loggedHandoffRefusal(callerId: string, targetId: string, refused: HandoffRefused): HandoffResult & { ok: false } {
  console.error(`[agent-host] handoff_session by ${callerId.slice(0, 8)} of ${targetId.slice(0, 8)} refused: ${JSON.stringify(refused)}`)
  return { ok: false, refused }
}
