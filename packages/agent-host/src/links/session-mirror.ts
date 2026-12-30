import { applyBackgroundTasks, applySessionState, HostSessionRow, isAssistantOrCoordinator, LiveStateFields, nextStateFor, NormalizedEvent, SessionInfo } from '@cc/protocol'
import { isObj } from '../kernel/json-value.js'
import type { HeadersMirror, SessionPatch } from './link-deps.js'

export function hiddenKind(s: unknown): boolean {
  return isObj(s) && isAssistantOrCoordinator(s.kind)
}

const FollowedFields = LiveStateFields.extend(SessionInfo.pick({ lastSeq: true }).shape)

type Heard = readonly [sid: string, raw: Record<string, unknown>]

export class SessionMirror {
  private shown = new Set<string>()
  private readonly coordinators = new Map<string, Record<string, unknown>>()
  private readonly heardSinceAsked = new Set<Heard[]>()

  constructor(
    private readonly id: string,
    private readonly mirror: HeadersMirror,
  ) {
    for (const s of mirror.read(id, 'sessions') ?? []) this.classify(s)
  }

  lastKnown(kind: 'sessions' | 'projects'): unknown[] | null {
    return this.mirror.read(this.id, kind)
  }

  async askList(kind: 'sessions' | 'projects', ask: () => Promise<unknown>): Promise<unknown> {
    const heard: Heard[] = []
    this.heardSinceAsked.add(heard)
    const list = await ask().finally(() => this.heardSinceAsked.delete(heard))
    if (!Array.isArray(list)) return list
    if (kind === 'sessions') this.replaceSessions(list, heard)
    else this.mirror.replace(this.id, 'projects', list)
    return list
  }

  private replaceSessions(list: unknown[], heard: readonly Heard[]): void {
    this.shown.clear()
    this.coordinators.clear()
    for (const s of list) this.classify(s)
    this.mirror.replace(this.id, 'sessions', list.filter((s) => !hiddenKind(s)))
    const listed = new Set(list.map((s) => (isObj(s) ? s.id : undefined)))
    for (const [sid, raw] of heard) {
      if (raw.type !== 'session_created' || !listed.has(sid)) this.apply(sid, raw)
      else if (isObj(raw.session)) this.mirror.patchSession(this.id, sid, { projectId: raw.session.projectId })
    }
  }

  hides(session: unknown): boolean {
    return hiddenKind(session)
  }

  unshown(sessionId: string): unknown {
    return this.coordinators.get(sessionId)
  }

  allUnshown(): unknown[] {
    return [...this.coordinators.values()]
  }

  follow(sid: string, raw: Record<string, unknown>): boolean {
    for (const heard of this.heardSinceAsked) heard.push([sid, raw])
    return this.apply(sid, raw)
  }

  private apply(sid: string, raw: Record<string, unknown>): boolean {
    if (raw.type === 'session_created') {
      this.classify(raw.session)
      if (isObj(raw.session) && !hiddenKind(raw.session)) this.mirror.upsertSession(this.id, raw.session)
    }
    if (raw.type === 'session_deleted') this.coordinators.delete(sid)
    if (!this.shown.has(sid)) return false
    if (raw.type === 'session_deleted') {
      this.shown.delete(sid)
      this.mirror.removeSession(this.id, sid)
    } else if (raw.type === 'session_title' && typeof raw.title === 'string') {
      this.mirror.patchSession(this.id, sid, { name: raw.title })
    } else if (raw.type === 'session_starred') {
      this.mirror.patchSession(this.id, sid, { starred: raw.starred === true })
    } else if (raw.type === 'session_owner') {
      this.mirror.patchSession(this.id, sid, { askedBy: raw.askedBy ?? null, parentSessionId: raw.parentSessionId ?? null })
    } else if (raw.type === 'interruption') {
      this.mirror.patchSession(this.id, sid, { interruption: raw.interruption ?? null, lastReadSeq: undefined })
    } else {
      this.followState(sid, raw)
    }
    return true
  }

  private followState(sid: string, raw: Record<string, unknown>): void {
    const e = NormalizedEvent.safeParse(raw)
    if (!e.success) return
    if (e.data.type === 'background_tasks') {
      const row = SessionInfo.pick({ backgroundTasks: true }).safeParse(this.mirror.session(this.id, sid))
      return this.mirror.patchSession(this.id, sid, { backgroundTasks: applyBackgroundTasks(row.data?.backgroundTasks ?? [], e.data) })
    }
    if (nextStateFor(e.data) === null && e.data.type !== 'activity') return
    const live = FollowedFields.safeParse(this.mirror.session(this.id, sid))
    if (!live.success) return
    const now = Date.now()
    applySessionState(live.data, e.data, now)
    const lastSeq = 'seq' in e.data && typeof e.data.seq === 'number' ? Math.max(live.data.lastSeq, e.data.seq) : live.data.lastSeq
    this.mirror.patchSession(this.id, sid, { ...live.data, lastSeq, lastActive: now })
  }

  async stampFromList(call: (method: string, params: unknown) => Promise<unknown>): Promise<void> {
    const answer = await call('host.sessions', {}).catch(() => null)
    if (!Array.isArray(answer)) return
    const rows = new Map((this.lastKnown('sessions') ?? []).flatMap((s) => (isObj(s) ? [[s.id, s] as const] : [])))
    const patches: SessionPatch[] = []
    for (const raw of answer) {
      const r = HostSessionRow.safeParse(raw)
      const at = r.success && r.data.lastActive ? Date.parse(`${r.data.lastActive.replace(' ', 'T')}:00Z`) : NaN
      if (!r.success || Number.isNaN(at)) continue
      const row = rows.get(r.data.sessionId)
      if (!row) continue
      if (typeof row.lastActive !== 'number' || row.lastActive < at) patches.push([r.data.sessionId, { lastActive: at }])
    }
    if (patches.length > 0) this.mirror.patchSessions(this.id, patches)
  }

  private classify(s: unknown): void {
    if (!isObj(s) || typeof s.id !== 'string') return
    if (!hiddenKind(s)) this.shown.add(s.id)
    if (s.kind === 'coordinator') this.coordinators.set(s.id, s)
  }
}
