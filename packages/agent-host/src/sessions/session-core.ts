import { withoutToolRecord, type NormalizedEvent, type PermissionPreset, type SessionInfo } from '@cc/protocol'
import type { AgentAdapter, SessionHandle } from '../adapters/contract.js'
import { isAssistantRow } from './session-facts.js'
import type { Store } from '../dev-services/store.js'
import { sessionNotFound } from '../kernel/rpc-error.js'

/** What a session's running process was started with, which can differ from its row (`SessionProcesses.running`) */
export type RunningConfig = { model: string | null; effort: string | null; verbosity: string | null; serviceTier: string | null; permissionPreset: PermissionPreset }

/**
 * What the session core gives the modules it wires (docs/architecture.md §2): the sessions it knows, their record, the tools'
 * adapters and live handles, and its events. Nothing else; a module's other needs are its own host type's, each taken from the
 * module that owns it. session-core.test.ts holds the member count. The sessions wire builds it with getters for its fields
 * (`SessionsModule.parts`), so each is read when used, never kept.
 */
export type SessionCore = {
  /**
   * Every session, in sidebar order, changed through the four members below. Read-only is shallow: it stops a map write and an assigned field, not Object.assign
   */
  readonly meta: ReadonlyMap<string, Readonly<SessionInfo>>
  /** A session's row taken in (a new session, or one loaded at start), or put in place of the one it had */
  putSession: (info: SessionInfo) => void
  /** Fields of the table's row `m` (the one `meta` gives), changed on that same object, so every module holding it reads them */
  writeSession: (m: Readonly<SessionInfo>, fields: Partial<SessionInfo>) => void
  /** A session's row let go: it was archived */
  dropSession: (sessionId: string) => void
  /** The rows put in the sidebar's order (`ids`, as the store keeps it) */
  orderSessions: (ids: readonly string[]) => void
  readonly store: Store
  readonly adapters: Map<string, AgentAdapter>
  /** The live processes, read-only to a module, which takes one in or lets it go through the two members below */
  readonly handles: ReadonlyMap<string, SessionHandle>
  putHandle: (sessionId: string, handle: SessionHandle) => void
  dropHandle: (sessionId: string) => void
  readonly emit: (e: NormalizedEvent) => void
  onEvent: (raw: NormalizedEvent, from?: SessionHandle | null) => void
}

/**
 * The sessions this host knows and their live processes, which the session core owns: the rows, read by every module and changed
 * only through the writes `SessionCore` names, and what the windows, the mail and the host read of them
 */
export class SessionTable {
  private readonly rows = new Map<string, SessionInfo>()
  readonly meta: SessionCore['meta'] = this.rows
  private readonly live = new Map<string, SessionHandle>()
  readonly handles: SessionCore['handles'] = this.live
  readonly putHandle: SessionCore['putHandle'] = (sessionId, handle) => void this.live.set(sessionId, handle)
  readonly dropHandle: SessionCore['dropHandle'] = (sessionId) => void this.live.delete(sessionId)
  readonly putSession: SessionCore['putSession'] = (info) => void this.rows.set(info.id, info)
  /** In place (#1143): a turn, a wake or a check holding a row saves that object */
  readonly writeSession: SessionCore['writeSession'] = (m, fields) => void Object.assign(m, fields)
  readonly dropSession: SessionCore['dropSession'] = (sessionId) => void this.rows.delete(sessionId)
  readonly orderSessions: SessionCore['orderSessions'] = (ids) => {
    const rank = new Map(ids.map((id, i) => [id, i]))
    const sorted = [...this.rows].sort((a, b) => (rank.get(a[0]) ?? 0) - (rank.get(b[0]) ?? 0))
    this.rows.clear()
    for (const [id, m] of sorted) this.rows.set(id, m)
  }

  /** Every session as the windows list it: live while it has a process, with the CLI version that process runs (#297) */
  listSessions(): SessionInfo[] {
    return [...this.rows.values()].map((s) => {
      const live = this.handles.has(s.id)
      return { ...s, live, agentVersion: live ? (s.agentVersion ?? null) : null }
    })
  }

  /** A session that is here (not in the trash); undefined for one that is gone (#1347) */
  sessionInfo(sessionId: string): Readonly<SessionInfo> | undefined {
    return this.rows.get(sessionId)
  }

  /** Whether a session has a live process */
  isLive(sessionId: string): boolean {
    return this.live.has(sessionId)
  }

  /** A session's row, or `session_not_found` */
  sessionOf(sessionId: string): Readonly<SessionInfo> {
    const m = this.rows.get(sessionId)
    if (!m) throw sessionNotFound(sessionId)
    return m
  }

  /** A session's live handle, or `session_not_found` */
  requireHandle(sessionId: string): SessionHandle {
    const h = this.live.get(sessionId)
    if (!h) throw sessionNotFound(sessionId)
    return h
  }

  /** The Assistant's session, null on a host without one: the newest, as the store answers it (`Store.sessions.assistantId`) */
  assistantId(): string | null {
    let newest: SessionInfo | null = null
    for (const m of this.rows.values()) {
      if (isAssistantRow(m) && (!newest || m.createdAt >= newest.createdAt)) newest = m
    }
    return newest?.id ?? null
  }
}

/**
 * Every event leaves the host here, and a tool's whole record does not leave with it (#221): the store keeps a
 * call's `input` and a result's `output`, and the UI and the apps get the card. One `cat` of a large file would
 * otherwise go to every window and sit in the reconnect log (transport/event-log.ts). A listener (`hear`) hears each event after it leaves
 */
export class EventsOut {
  private readonly heard: ((e: NormalizedEvent) => void)[] = []
  constructor(private readonly out: (e: NormalizedEvent) => void) {}

  readonly emit = (full: NormalizedEvent): void => {
    const e = withoutToolRecord(full)
    this.out(e)
    for (const listener of this.heard) listener(e)
  }

  hear(listener: (e: NormalizedEvent) => void): void {
    this.heard.push(listener)
  }
}
