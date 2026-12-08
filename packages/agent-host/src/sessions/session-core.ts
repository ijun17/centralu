import type { NormalizedEvent, PermissionPreset, SessionInfo } from '@cc/protocol'
import type { AgentAdapter, SessionHandle } from '../adapters/contract.js'
import type { Store } from '../dev-services/store.js'

/** What a session's running process was started with, which can differ from its row (`SessionProcesses.running`) */
export type RunningConfig = { model: string | null; effort: string | null; verbosity: string | null; serviceTier: string | null; permissionPreset: PermissionPreset }

/**
 * What the session core gives the modules it wires (docs/architecture.md §2): the sessions it knows, their record, the tools'
 * adapters and live handles, and its events. Nothing else; a module's other needs are its own host type's, each taken from the
 * module that owns it. session-core.test.ts holds the member count. The manager builds it with getters for its fields
 * (`SessionManager.parts`), so each is read when used, never kept.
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
  readonly handles: Map<string, SessionHandle>
  readonly emit: (e: NormalizedEvent) => void
  onEvent: (raw: NormalizedEvent, from?: SessionHandle | null) => void
}

/** `SessionCore`'s writes over the core's map, in place (#1143): a turn, a wake or a check holding a row saves that object */
export function rowWrites(meta: Map<string, SessionInfo>): Pick<SessionCore, 'putSession' | 'writeSession' | 'dropSession' | 'orderSessions'> {
  return {
    putSession: (info) => void meta.set(info.id, info),
    writeSession: (m, fields) => void Object.assign(m, fields),
    dropSession: (sessionId) => void meta.delete(sessionId),
    orderSessions: (ids) => {
      const rank = new Map(ids.map((id, i) => [id, i]))
      const sorted = [...meta].sort((a, b) => (rank.get(a[0]) ?? 0) - (rank.get(b[0]) ?? 0))
      meta.clear()
      for (const [id, m] of sorted) meta.set(id, m)
    },
  }
}
