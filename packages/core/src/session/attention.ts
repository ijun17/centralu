import { agentLook, inInbox, needsAnswer, unseenStop, type AgentLook } from '@cc/protocol/client'
import type { SessionSummary } from './reducer.js'

type Standing = { state: unknown } & Partial<Pick<SessionSummary, 'pendingApproval' | 'pendingQuestions' | 'interruption' | 'backgroundTasks'>>

export function waitsFor(s: Standing): 'answer' | 'look' | null {
  if (needsAnswer(s)) return 'answer'
  return inInbox(s) ? 'look' : null
}

export function sessionLook(s: Standing): AgentLook {
  const look = agentLook(s)
  return look === 'stopped' && waitsFor(s) === null ? 'finished' : look
}

export const takesDone = (s: Standing & { arrival?: unknown }): boolean => s.state === 'error' || s.arrival !== undefined || unseenStop(s)

export function toolStuck(s: Pick<SessionSummary, 'state' | 'limit' | 'interruption'>): boolean {
  return s.state === 'error' || !!s.limit || s.interruption?.reason === 'limit'
}
