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
  /** Every session this host knows, in sidebar order */
  readonly meta: Map<string, SessionInfo>
  readonly store: Store
  readonly adapters: Map<string, AgentAdapter>
  readonly handles: Map<string, SessionHandle>
  readonly emit: (e: NormalizedEvent) => void
  onEvent: (raw: NormalizedEvent, from?: SessionHandle | null) => void
}
