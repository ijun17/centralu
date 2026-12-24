import { applySessionState, HostSessionRow, isAssistantOrCoordinator, LiveStateFields, nextStateFor, NormalizedEvent } from '@cc/protocol'
import { isObj } from '../kernel/json-value.js'
import type { HeadersMirror } from './link-deps.js'

export function hiddenKind(s: unknown): boolean {
  return isObj(s) && isAssistantOrCoordinator(s.kind)
}

export class SessionMirror {
  private shown = new Set<string>()
  private readonly coordinators = new Map<string, Record<string, unknown>>()

  constructor(
    private readonly id: string,
    private readonly mirror: HeadersMirror,
  ) {
    for (const s of mirror.read(id, 'sessions') ?? []) this.classify(s)
  }

  lastKnown(kind: 'sessions' | 'projects'): unknown[] | null {
    return this.mirror.read(this.id, kind)
  }

  observe(kind: 'sessions' | 'projects', list: unknown[]): void {
    if (kind === 'sessions') {
      this.shown.clear()
      this.coordinators.clear()
      for (const s of list) this.classify(s)
      this.mirror.replace(this.id, 'sessions', list.filter((s) => !hiddenKind(s)))
    } else {
      this.mirror.replace(this.id, 'projects', list)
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
    } else if (raw.type === 'session_owner') {
      this.mirror.patchSession(this.id, sid, { askedBy: raw.askedBy ?? null, parentSessionId: raw.parentSessionId ?? null })
    } else if (raw.type === 'session_starred' && typeof raw.starred === 'boolean') {
      this.mirror.patchSession(this.id, sid, { starred: raw.starred })
    } else if (raw.type === 'session_read') {
      this.followRead(sid, raw.lastReadSeq)
    } else if (raw.type === 'user_message') {
      this.followRead(sid, raw.seq)
    } else {
      this.followState(sid, raw)
    }
    return true
  }

  private row(sid: string): Record<string, unknown> | undefined {
    return (this.mirror.read(this.id, 'sessions') ?? []).filter(isObj).find((s) => s.id === sid)
  }

  private followRead(sid: string, seq: unknown): void {
    if (typeof seq === 'number' && seq > Number(this.row(sid)?.lastReadSeq)) this.mirror.patchSession(this.id, sid, { lastReadSeq: seq })
  }

  private followState(sid: string, raw: Record<string, unknown>): void {
    const e = NormalizedEvent.safeParse(raw)
    if (!e.success || (nextStateFor(e.data) === null && e.data.type !== 'activity')) return
    const live = LiveStateFields.safeParse(this.row(sid))
    if (!live.success) return
    const now = Date.now()
    applySessionState(live.data, e.data, now)
    this.mirror.patchSession(this.id, sid, { ...live.data, lastActive: now })
  }

  async stampFromList(call: (method: string, params: unknown) => Promise<unknown>): Promise<void> {
    const answer = await call('host.sessions', {}).catch(() => null)
    if (!Array.isArray(answer)) return
    const rows = this.lastKnown('sessions') ?? []
    for (const raw of answer) {
      const r = HostSessionRow.safeParse(raw)
      const at = r.success && r.data.lastActive ? Date.parse(`${r.data.lastActive.replace(' ', 'T')}:00Z`) : NaN
      if (!r.success || Number.isNaN(at)) continue
      const row = rows.find((s) => isObj(s) && s.id === r.data.sessionId)
      if (!isObj(row)) continue
      if (typeof row.lastActive !== 'number' || row.lastActive < at) this.mirror.patchSession(this.id, r.data.sessionId, { lastActive: at })
    }
  }

  private classify(s: unknown): void {
    if (!isObj(s) || typeof s.id !== 'string') return
    if (!hiddenKind(s)) this.shown.add(s.id)
    if (s.kind === 'coordinator') this.coordinators.set(s.id, s)
  }
}
