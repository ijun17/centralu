import { agentLook, inboxListing, needsAnswer, type AgentLook } from '@cc/protocol/client'
import { isUnread, type ReadTracked } from '../unread/unread.js'
import type { SessionSummary } from './reducer.js'

type Standing = Pick<SessionSummary, 'state'> & Partial<Pick<SessionSummary, 'pendingApproval' | 'pendingQuestions' | 'interruption' | 'backgroundTasks'>>

export function waitsFor(s: Standing & ReadTracked): 'answer' | 'look' | null {
  if (needsAnswer(s)) return 'answer'
  const listing = inboxListing(s)
  return listing === 'always' || (listing === 'unread' && isUnread(s)) ? 'look' : null
}

export function sessionLook(s: Standing & ReadTracked): AgentLook {
  const look = agentLook(s)
  return look === 'stopped' && waitsFor(s) === null ? 'finished' : look
}

export function doneMeans(s: Standing & { arrival?: unknown }): 'clearError' | 'markRead' | null {
  if (s.state === 'error') return 'clearError'
  return s.arrival !== undefined || inboxListing(s) === 'unread' ? 'markRead' : null
}

export function toolStuck(s: Pick<SessionSummary, 'state' | 'limit' | 'interruption'>): boolean {
  return s.state === 'error' || !!s.limit || s.interruption?.reason === 'limit'
}
