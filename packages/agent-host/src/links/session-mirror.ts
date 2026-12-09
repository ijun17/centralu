import { applySessionState, HostSessionRow, isAssistantOrCoordinator, LiveStateFields, nextStateFor, NormalizedEvent } from '@cc/protocol'
import { isObj } from '../kernel/json-value.js'
import type { HeadersMirror } from './link-deps.js'

/** A session the hub does not show: the remote's Assistant (under either of its kind values, #2133), or a session an older build kept as a coordinator (§3.4) */
export function hiddenKind(s: unknown): boolean {
  return isObj(s) && isAssistantOrCoordinator(s.kind)
}

/** One linked machine's sessions and projects in the headers mirror, as its lists and events say them */
export class SessionMirror {
  /** Sessions of the remote the hub shows, by the remote's id. Events of any other session are not passed on */
  private shown = new Set<string>()
  /** The remote's coordinators as it last gave them: not shown, but read by a reader (#1941, `unshown`) */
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

  /** Every session it does not show that a reader still reads: the remote's coordinators, sessions to the tools (#2633) */
  allUnshown(): unknown[] {
    return [...this.coordinators.values()]
  }

  /** An event of session `sid`, into the mirror: false for a session the hub does not show, whose events are passed on to no one */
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
      // A handoff there moved this session to the session that took over (#693)
      this.mirror.patchSession(this.id, sid, { askedBy: raw.askedBy ?? null, parentSessionId: raw.parentSessionId ?? null })
    } else {
      this.followState(sid, raw)
    }
    return true
  }

  /**
   * The mirror's row follows every event that moves the session's state (#2288), by the one state rule the machine's host and
   * the windows run (`applySessionState`). Taking `state_change` alone would leave the row as it was at a turn's end
   * (`turn_complete`), a card, a limit or an error: a finished session would read as working to every reader of the mirror. An
   * `activity` (a compaction, a review, a retry: rare) is followed too, as the rule writes it. An event or a row this build
   * cannot read changes nothing; the machine's next list replaces the rows whole (`observe`).
   */
  private followState(sid: string, raw: Record<string, unknown>): void {
    const e = NormalizedEvent.safeParse(raw)
    if (!e.success || (nextStateFor(e.data) === null && e.data.type !== 'activity')) return
    const row = (this.mirror.read(this.id, 'sessions') ?? []).find((s) => isObj(s) && s.id === sid)
    const live = LiveStateFields.safeParse(row)
    if (!live.success) return
    const now = Date.now()
    applySessionState(live.data, e.data, now)
    // The session did something now: its last activity, which `sessions find` orders by (owner 12-05, option B)
    this.mirror.patchSession(this.id, sid, { ...live.data, lastActive: now })
  }

  /**
   * The last activity of each listed session, as the machine's own list of its sessions says it (`host.sessions`, its minute in UTC,
   * transcript-view.ts lastActiveOf), read once with the lists at each connect; a later stamp from an event stands. A machine
   * that cannot say (an older build, a failed answer) leaves the stamps as they were
   */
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
