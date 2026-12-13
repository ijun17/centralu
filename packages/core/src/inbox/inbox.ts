import { inboxListing, needsAnswer, type Interruption, type SessionState, type TurnBy } from '@cc/protocol/client'
import { isUnread, type ReadTracked } from '../unread/unread.js'

export type InboxCandidate = {
  id: string
  projectId: string | null
  name: string
  state: SessionState
  waitingSince: number | null
  lastSeq: number
  lastReadSeq: number
  preview?: string
  interruption?: Interruption | null
  turnBy?: TurnBy | null
  asking?: boolean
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
    name: `New app: ${a.title}`,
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
    name: p.kind === 'mcp' ? `Install MCP server ${p.name}` : `Save skill ${p.name}`,
    state: 'waiting_approval' as const,
    waitingSince: p.at ?? null,
    lastSeq: 0,
    lastReadSeq: 0,
    proposal: p,
  }))
}

export type InboxItem = InboxCandidate & {
  unread: boolean
  waitingMs: number
}

export function isListedWaiting(s: { state: SessionState; interruption?: Interruption | null; turnBy?: TurnBy | null } & ReadTracked): boolean {
  const listing = inboxListing(s)
  return listing === 'always' || (listing === 'unread' && isUnread(s))
}

export function waitsOnAnswer(it: Pick<InboxCandidate, 'state' | 'proposal'>): boolean {
  return needsAnswer(it) && !it.proposal
}

export const waitedAt = (s: { waitingSince: number | null }): number => s.waitingSince ?? Number.MAX_SAFE_INTEGER

export function buildInbox(sessions: readonly InboxCandidate[], now: number): InboxItem[] {
  return sessions
    .filter(isListedWaiting)
    .map((s) => ({
      ...s,
      waitingSince: s.waitingSince ?? s.interruption?.at ?? null,
      unread: isUnread(s),
    }))
    .map((s) => ({ ...s, waitingMs: s.waitingSince == null ? 0 : Math.max(0, now - s.waitingSince) }))
    .sort((a, b) => waitedAt(b) - waitedAt(a) || a.id.localeCompare(b.id))
}

export type WaitingCounts = { approval: number; error: number; input: number }

export function countWaiting(sessions: readonly InboxCandidate[]): WaitingCounts {
  const c: WaitingCounts = { approval: 0, error: 0, input: 0 }
  for (const s of sessions) {
    if (!isListedWaiting(s)) continue
    if (s.state === 'waiting_approval') c.approval++
    else if (s.state === 'error' || s.interruption) c.error++
    else if (s.state === 'waiting_input') c.input++
  }
  return c
}

export function nextWaitingSession(inbox: readonly InboxItem[], currentId: string | null): string | null {
  const first = inbox[0]
  if (!first) return null
  if (currentId == null) return first.id
  const idx = inbox.findIndex((i) => i.id === currentId)
  if (idx === -1) return first.id
  return (inbox[(idx + 1) % inbox.length] ?? first).id
}

