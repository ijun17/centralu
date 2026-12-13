import { appArrivalCandidates, buildInbox, listedState, pendingProposals, proposalCandidates, type InboxCandidate, type InboxItem, type SessionSummary } from '@cc/core'
import type { AppState } from './state.js'

const toCandidate = (x: SessionSummary) => ({
  id: x.id, projectId: x.projectId, name: x.name,
  state: listedState(x),
  asking: x.pendingQuestions.length > 0,
  waitingSince: x.waitingSince, lastSeq: x.lastSeq, lastReadSeq: x.lastReadSeq,
  preview: x.preview, interruption: x.interruption ?? null, turnBy: x.turnBy ?? null,
})

export function candidates(state: Pick<AppState, 'sessions' | 'mcpProposals' | 'skillProposals' | 'appArrivals'>): InboxCandidate[] {
  return [...Object.values(state.sessions).map(toCandidate), ...proposalCandidates(pendingProposals(state)), ...appArrivalCandidates(state.appArrivals)]
}

export function computeInbox(state: AppState, now = Date.now()): InboxItem[] {
  return buildInbox(candidates(state), now)
}

export function currentWaitingId(state: AppState): string | null {
  if (state.view === 'assistant') {
    const last = computeInbox(state).findLast((i) => i.proposal)
    if (last) return last.id
  }
  return state.focusedSessionId
}

