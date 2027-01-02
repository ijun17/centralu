import type { NormalizedEvent, SessionInfo } from '@cc/protocol/client'
import { initialSession, type SessionSummary } from '@cc/core'
import type { AppState } from './state.js'

function liveFactsOf(
  s: SessionInfo,
): Pick<
  SessionSummary,
  'pendingApproval' | 'pendingQuestions' | 'activity' | 'limit' | 'context' | 'backgroundTasks' | 'agentVersion' | 'machine' | 'unreachable' | 'interruption' | 'lostInTurn'
> {
  return {
    pendingApproval: s.pendingApproval,
    pendingQuestions: s.pendingQuestions,
    activity: s.activity,
    limit: s.limit,
    context: s.context,
    backgroundTasks: s.backgroundTasks,
    agentVersion: s.agentVersion,
    machine: s.machine ?? null,
    unreachable: s.unreachable === true,
    interruption: s.interruption ?? null,
    lostInTurn: false,
  }
}

export function sessionFromInfo(f: SessionInfo, cur?: SessionSummary): SessionSummary {
  return {
    ...(cur ?? initialSession({ id: f.id, projectId: f.projectId, name: f.name, tool: f.tool })),
    projectId: f.projectId,
    kind: f.kind,
    appId: f.appId,
    askedBy: f.askedBy ?? null,
    starred: f.starred ?? false,
    lastError: f.lastError ?? null,
    goal: f.goal,
    tool: f.tool,
    name: f.name,
    autoNamed: f.autoNamed,
    state: f.state,
    live: f.live,
    lastSeq: Math.max(cur?.lastSeq ?? 0, f.lastSeq),
    waitingSince: f.waitingSince,
    model: f.model,
    effort: f.effort,
    verbosity: f.verbosity,
    serviceTier: f.serviceTier,
    worktree: f.worktree,
    folder: f.folder,
    parentSessionId: f.parentSessionId,
    merged: f.worktreeMerged,
    pr: f.worktreePr,
    ...liveFactsOf(f),
  }
}

type LiveEventFields = Map<string, Set<keyof SessionSummary>>
export const liveEventWatchers = new Set<LiveEventFields>()

export function watchLiveEvents(): { touched: LiveEventFields; stop: () => void } {
  const touched: LiveEventFields = new Map()
  liveEventWatchers.add(touched)
  return { touched, stop: () => liveEventWatchers.delete(touched) }
}

export function mergeListedSince(
  asked: Record<string, SessionSummary>,
  now: Record<string, SessionSummary>,
  fresh: Iterable<SessionInfo>,
  touched: ReadonlyMap<string, ReadonlySet<keyof SessionSummary>>,
  include: (s: SessionSummary) => boolean = () => true,
): { sessions: Record<string, SessionSummary>; gone: Set<string> } {
  const listed = new Map<string, SessionInfo>()
  for (const f of fresh) listed.set(f.id, f)
  const sessions: Record<string, SessionSummary> = {}
  const gone = new Set<string>()
  for (const [id, cur] of Object.entries(now)) {
    if (!include(cur)) sessions[id] = cur
    else if (listed.has(id)) sessions[id] = keepChangedSince(asked[id], cur, sessionFromInfo(listed.get(id)!, cur), touched.get(id))
    else if (!asked[id] || touched.has(id)) sessions[id] = cur
    else gone.add(id)
  }
  for (const [id, f] of listed) if (!sessions[id] && !gone.has(id) && !asked[id]) sessions[id] = sessionFromInfo(f)
  return { sessions, gone }
}

function keepChangedSince(asked: SessionSummary | undefined, cur: SessionSummary, merged: SessionSummary, reported?: ReadonlySet<keyof SessionSummary>): SessionSummary {
  if (cur === asked && !reported?.size) return merged
  if (!asked) return cur
  const out = { ...merged } as Record<string, unknown>
  const was = asked as Record<string, unknown>
  for (const [k, v] of Object.entries(cur)) if (v !== was[k]) out[k] = v
  for (const k of reported ?? []) out[k] = cur[k]
  return out as SessionSummary
}

export function trackWorkingSince(
  prev: Record<string, number>,
  sessions: Record<string, SessionSummary>,
  now: number,
): Record<string, number> {
  let next = prev
  const copy = () => (next === prev ? (next = { ...prev }) : next)
  for (const s of Object.values(sessions)) {
    if (s.state === 'working') {
      if (prev[s.id] == null) copy()[s.id] = now
    } else if (prev[s.id] != null) {
      delete copy()[s.id]
    }
  }
  for (const id of Object.keys(prev)) if (!sessions[id]) delete copy()[id]
  return next
}

export function forgetSessions(s: AppState, gone: ReadonlySet<string>): Partial<AppState> {
  if (gone.size === 0) return {}
  const keep = <T,>(obj: Record<string, T>): Record<string, T> => {
    const out: Record<string, T> = {}
    for (const [id, v] of Object.entries(obj)) if (!gone.has(id)) out[id] = v
    return out
  }
  for (const id of gone) pendingEvents.delete(id)
  const unsent = (id: string) =>
    [...(s.chat[id] ?? []).map((it) => (it.kind === 'user' && it.pending ? it.text : '')), s.drafts[id]?.text ?? '', ...Object.entries(s.replyDrafts).map(([place, { text }]) => (place.startsWith(`${id}:`) ? text : ''))].filter((text) => text.trim()).join('\n')
  const lost = [...gone].map((id) => ({ sessionId: id, name: s.sessions[id]?.name ?? null, text: unsent(id) })).filter((d) => d.text)
  return {
    ...(lost.length ? { keptDrafts: [...s.keptDrafts.filter((d) => !gone.has(d.sessionId)), ...lost] } : {}),
    chat: keep(s.chat),
    inlineViews: keep(s.inlineViews),
    scrollAnchor: keep(s.scrollAnchor),
    history: keep(s.history),
    heardAside: keep(s.heardAside),
    held: keep(s.held),
    askBefore: keep(s.askBefore),
    subagentSteps: keep(s.subagentSteps),
    foldOpen: keep(s.foldOpen),
    drafts: keep(s.drafts),
    replyingTo: keep(s.replyingTo),
    replyDrafts: Object.fromEntries(Object.entries(s.replyDrafts).filter(([place]) => !gone.has(place.split(':')[0] ?? ''))),
    stickToBottom: keep(s.stickToBottom),
    searchTargets: keep(s.searchTargets),
    wakeError: keep(s.wakeError),
    wakeLocked: keep(s.wakeLocked),
    focusedSessionId: s.focusedSessionId && gone.has(s.focusedSessionId) ? null : s.focusedSessionId,
    assistantId: s.assistantId && gone.has(s.assistantId) ? null : s.assistantId,
  }
}

const pendingEvents = new Map<string, { since: number; events: { e: NormalizedEvent; id: string | undefined }[] }>()

export function heldEventCounts(): { sessions: number; events: number; watchers: number } {
  let events = 0
  for (const p of pendingEvents.values()) events += p.events.length
  return { sessions: pendingEvents.size, events, watchers: liveEventWatchers.size }
}

export const PENDING_EVENTS_MAX = 2000
export const PENDING_EVENTS_MAX_AGE_MS = 10 * 60_000

export function penEvent(sessionId: string, e: NormalizedEvent, id: string | undefined, now: number): void {
  for (const [id, pen] of pendingEvents) if (now - pen.since > PENDING_EVENTS_MAX_AGE_MS) pendingEvents.delete(id)
  let pen = pendingEvents.get(sessionId)
  if (!pen) pendingEvents.set(sessionId, (pen = { since: now, events: [] }))
  pen.events.push({ e, id })
  if (pen.events.length > PENDING_EVENTS_MAX) pen.events.splice(0, PENDING_EVENTS_MAX / 2)
}

export function replayPendingEvents(get: () => AppState): void {
  for (const id of [...pendingEvents.keys()]) {
    if (!get().sessions[id]) continue
    const buffered = pendingEvents.get(id)!
    pendingEvents.delete(id)
    for (const { e, id } of buffered.events) get().dispatchEvent(e, id)
  }
}
