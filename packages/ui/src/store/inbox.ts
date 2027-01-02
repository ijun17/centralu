import { appArrivalCandidates, buildInbox, countWaiting, pendingProposals, proposalCandidates, type InboxCandidate, type InboxItem, type WaitingCounts } from '@cc/core'
import type { AppState } from './state.js'

export function candidates(state: Pick<AppState, 'sessions' | 'mcpProposals' | 'skillProposals' | 'appArrivals'>): InboxCandidate[] {
  return [...Object.values(state.sessions), ...proposalCandidates(pendingProposals(state)), ...appArrivalCandidates(state.appArrivals)]
}

export function computeInbox(state: AppState, now = Date.now()): InboxItem[] {
  return buildInbox(candidates(state), now)
}

export function inboxCounts(state: AppState): WaitingCounts {
  const own = countWaiting(candidates(state))
  const mail = state.mail?.waiting.length ?? 0
  return { ...own, total: own.total + mail, answers: own.answers + mail }
}

export const numberOnIcon = (state: AppState): number => inboxCounts(state).total + state.hostRequests.length

export function currentWaitingId(state: AppState): string | null {
  if (state.view === 'assistant') {
    const last = computeInbox(state).findLast((i) => i.proposal)
    if (last) return last.id
  }
  return state.focusedSessionId
}
