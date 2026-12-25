import { isLossAlone, turnStop } from '@cc/protocol/client'
import { waitsFor } from '../session/attention.js'
import type { SessionSummary } from '../session/reducer.js'

export type InboxCandidate = Pick<SessionSummary, 'id' | 'projectId' | 'name' | 'state' | 'waitingSince'> &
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
    proposal: p,
  }))
}

export type InboxItem = InboxCandidate & { waitingSince: number }

const isListed = (c: InboxCandidate): boolean => c.arrival !== undefined || waitsFor(c) !== null

export function buildInbox(candidates: readonly InboxCandidate[], now: number): InboxItem[] {
  return candidates
    .filter(isListed)
    .map((c) => ({ ...c, waitingSince: c.waitingSince ?? c.interruption?.at ?? now }))
    .sort((a, b) => b.waitingSince - a.waitingSince || a.id.localeCompare(b.id))
}

export type WaitingCounts = { total: number; answers: number; stops: number }

export function countWaiting(candidates: readonly InboxCandidate[]): WaitingCounts {
  const listed = candidates.filter(isListed)
  const waiting = (kind: 'answer' | 'look') => listed.filter((c) => waitsFor(c) === kind).length
  return { total: listed.length, answers: waiting('answer'), stops: waiting('look') }
}

export type Arrival = { what: string; sharedCause: boolean }

export function arrivalOf(c: Partial<Pick<InboxCandidate, 'pendingApproval' | 'pendingQuestions' | 'interruption'>> & Pick<InboxCandidate, 'state'>): Arrival | null {
  const card = c.pendingApproval?.requestId ?? c.pendingQuestions?.[0]?.requestId
  if (card !== undefined) return { what: `card:${card}`, sharedCause: false }
  const stop = turnStop(c)
  if (!stop || stop.kind === 'wait') return null
  const lossAlone = stop.kind === 'stopped' && isLossAlone(stop)
  if (stop.kind === 'error' || (lossAlone && stop.error)) return { what: 'error', sharedCause: false }
  return lossAlone ? null : { what: `stop:${stop.reason}`, sharedCause: stop.reason !== 'interrupted' && !stop.undelivered }
}

export function listedAlready(before: SessionSummary, now: SessionSummary): boolean {
  const arrival = arrivalOf(now)?.what
  const sameError = arrival === 'error' && before.state === 'error'
  return waitsFor(before) !== null && (sameError || arrivalOf(before)?.what === arrival)
}

export function nextWaitingSession(inbox: readonly InboxItem[], currentId: string | null): string | null {
  const first = inbox[0]
  if (!first) return null
  if (currentId == null) return first.id
  const idx = inbox.findIndex((i) => i.id === currentId)
  if (idx === -1) return first.id
  return (inbox[(idx + 1) % inbox.length] ?? first).id
}

