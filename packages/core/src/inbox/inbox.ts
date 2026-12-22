import { inboxListing, needsAnswer, turnStop, type Interruption, type SessionState } from '@cc/protocol/client'
import type { SessionSummary } from '../session/reducer.js'
import { isUnread, type ReadTracked } from '../unread/unread.js'

export type InboxCandidate = Pick<SessionSummary, 'id' | 'projectId' | 'name' | 'state' | 'waitingSince' | 'lastSeq' | 'lastReadSeq'> &
  Partial<Pick<SessionSummary, 'pendingApproval' | 'pendingQuestions' | 'interruption' | 'lastError'>> & {
    proposal?: PendingProposal
    arrival?: AppArrival
  }

export type AppArrival = { key: string; projectId: string; appId: string; title: string; asks: string[]; at: number }

export const APP_ARRIVAL_ID_PREFIX = 'app-arrival:'

export const isAppArrivalId = (id: string): boolean => id.startsWith(APP_ARRIVAL_ID_PREFIX)

export function appArrivalCandidates(arrivals: readonly AppArrival[]): InboxCandidate[] {
  return arrivals.map((a) => ({
    id: `${APP_ARRIVAL_ID_PREFIX}${a.key}`,
    projectId: a.projectId,
    name: a.title,
    state: 'waiting_input' as const,
    waitingSince: a.at,
    lastSeq: 1,
    lastReadSeq: 0,
    arrival: a,
  }))
}

export function noteAppArrivals(
  apps: readonly { key: string; projectId: string | null; appId: string; title: string; asks: string[] }[],
  trusted: ReadonlySet<string>,
  seen: Readonly<Record<string, readonly string[]>>,
  now: number,
): { seen: Record<string, string[]>; arrived: AppArrival[] } {
  const next: Record<string, string[]> = {}
  const arrived: AppArrival[] = []
  for (const projectId of trusted) {
    const mine = apps.filter((a) => a.projectId === projectId)
    const before = seen[projectId]
    if (before) for (const a of mine) if (!before.includes(a.key)) arrived.push({ key: a.key, projectId, appId: a.appId, title: a.title, asks: a.asks, at: now })
    next[projectId] = [...new Set([...(before ?? []), ...mine.map((a) => a.key)])].sort()
  }
  return { seen: next, arrived }
}

export type PendingProposal = { kind: 'mcp' | 'skill'; name: string; at?: number }

export function stampProposals<T extends { name: string }>(prev: readonly { name: string; at?: number }[], next: readonly T[], now: number): (T & { at: number })[] {
  return next.map((p) => ({ ...p, at: prev.find((x) => x.name === p.name)?.at ?? now }))
}

export const PROPOSAL_ID_PREFIX = 'proposal:'

export const isProposalId = (id: string): boolean => id.startsWith(PROPOSAL_ID_PREFIX)

export function pendingProposals(lists: { mcpProposals: readonly { name: string; at?: number }[]; skillProposals: readonly { name: string; at?: number }[] }): PendingProposal[] {
  return [
    ...lists.skillProposals.map((p) => ({ kind: 'skill' as const, name: p.name, at: p.at })),
    ...lists.mcpProposals.map((p) => ({ kind: 'mcp' as const, name: p.name, at: p.at })),
  ]
}

export function proposalCandidates(pending: readonly PendingProposal[]): InboxCandidate[] {
  return pending.map((p) => ({
    id: `${PROPOSAL_ID_PREFIX}${p.kind}:${p.name}`,
    projectId: null,
    name: p.name,
    state: 'waiting_approval' as const,
    waitingSince: p.at ?? null,
    lastSeq: 0,
    lastReadSeq: 0,
    proposal: p,
  }))
}

export type InboxItem = InboxCandidate & { waitingSince: number; unread: boolean }

export function isListedWaiting(s: { state: SessionState; interruption?: Interruption | null } & ReadTracked): boolean {
  const listing = inboxListing(s)
  return listing === 'always' || (listing === 'unread' && isUnread(s))
}

const isListed = (c: InboxCandidate): boolean => c.arrival !== undefined || isListedWaiting(c)

export function buildInbox(candidates: readonly InboxCandidate[], now: number): InboxItem[] {
  return candidates
    .filter(isListed)
    .map((c) => ({ ...c, waitingSince: c.waitingSince ?? c.interruption?.at ?? now, unread: isUnread(c) }))
    .sort((a, b) => b.waitingSince - a.waitingSince || a.id.localeCompare(b.id))
}

export type WaitingCounts = { total: number; answers: number; stops: number }

export function countWaiting(candidates: readonly InboxCandidate[]): WaitingCounts {
  const listed = candidates.filter(isListed)
  const answers = listed.filter(needsAnswer).length
  return { total: listed.length, answers, stops: listed.filter((c) => !c.arrival).length - answers }
}

export type Arrival = { what: string; sharedCause: boolean }

export function arrivalOf(c: Partial<Pick<InboxCandidate, 'pendingApproval' | 'pendingQuestions' | 'interruption'>> & Pick<InboxCandidate, 'state'>): Arrival | null {
  const card = c.pendingApproval?.requestId ?? c.pendingQuestions?.[0]?.requestId
  if (card !== undefined) return { what: `card:${card}`, sharedCause: false }
  const stop = turnStop(c)
  if (stop?.kind === 'error') return { what: 'error', sharedCause: false }
  return stop?.kind === 'stopped' ? { what: `stop:${stop.reason}`, sharedCause: stop.reason !== 'interrupted' } : null
}

export function nextWaitingSession(inbox: readonly InboxItem[], currentId: string | null): string | null {
  const first = inbox[0]
  if (!first) return null
  if (currentId == null) return first.id
  const idx = inbox.findIndex((i) => i.id === currentId)
  if (idx === -1) return first.id
  return (inbox[(idx + 1) % inbox.length] ?? first).id
}

