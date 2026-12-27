import { withoutToolRecord, type NormalizedEvent, type PermissionPreset, type SessionInfo, type ToolName } from '@cc/protocol'
import type { AgentAdapter, SessionHandle } from '../adapters/contract.js'
import { holdsConversation, isAssistantRow } from './session-facts.js'
import type { Store } from '../dev-services/store.js'
import type { LinkedSessions } from '../kernel/linked-sessions.js'
import type { SystemEnd } from '../lifecycle/system-end.js'
import type { UpdateResumeFolder } from '../updates/port.js'
import { sessionNotFound } from '../kernel/rpc-error.js'

export type RunningConfig = { model: string | null; effort: string | null; verbosity: string | null; serviceTier: string | null; permissionPreset: PermissionPreset }

export type InstalledVersions = { installedNow(tool: ToolName): string | null; readyToStart(tool: ToolName): Promise<void> }

export type KeeperOpts = {
  worktreeRoot?: string
  updateResume?: UpdateResumeFolder
  systemEnd?: SystemEnd | null
}

export type HostValues = {
  readonly endpoint: ((sessionId: string) => { url: string; token: string; credential?: string } | null) | undefined
  readonly keeperOpts: KeeperOpts
  readonly versions: { peek(): InstalledVersions | undefined }
  linkedReader: () => LinkedSessions | null
}

export type StartInFlight = { projectId: string | null; cwd: string; row: Readonly<SessionInfo> | null; early: NormalizedEvent[]; ended?: Promise<unknown> }

export type SessionCore = {
  readonly meta: ReadonlyMap<string, Readonly<SessionInfo>>
  readonly starting: Map<string, StartInFlight>
  rowOf: (sessionId: string) => Readonly<SessionInfo> | null
  onConversation: (tool: string, externalId: string) => Readonly<SessionInfo>[]
  putSession: (info: SessionInfo) => void
  writeSession: (m: Readonly<SessionInfo>, fields: Partial<SessionInfo>) => void
  saveIfChanged: (m: Readonly<SessionInfo>, save: () => void) => void
  dropSession: (sessionId: string) => void
  orderSessions: (ids: readonly string[]) => void
  readonly store: Store
  readonly adapters: Map<string, AgentAdapter>
  readonly handles: ReadonlyMap<string, SessionHandle>
  putHandle: (sessionId: string, handle: SessionHandle) => void
  dropHandle: (sessionId: string) => void
  readonly emit: (e: NormalizedEvent) => void
}

export function liveTools(core: Pick<SessionCore, 'handles' | 'meta'>): ToolName[] {
  return [...new Set([...core.handles.keys()].map((id) => core.meta.get(id)?.tool).filter((t): t is ToolName => t !== undefined))]
}

export class SessionTable {
  private readonly rows = new Map<string, SessionInfo>()
  private readonly unsaved = new WeakSet<Readonly<SessionInfo>>()
  readonly meta: SessionCore['meta'] = this.rows
  readonly starting: SessionCore['starting'] = new Map()
  readonly rowOf: SessionCore['rowOf'] = (sessionId) => this.rows.get(sessionId) ?? this.starting.get(sessionId)?.row ?? null
  readonly onConversation: SessionCore['onConversation'] = (tool, externalId) =>
    [...this.rows.values(), ...[...this.starting.values()].flatMap((s) => s.row ?? [])].filter((m) => m.tool === tool && holdsConversation(m, externalId))
  private readonly live = new Map<string, SessionHandle>()
  readonly handles: SessionCore['handles'] = this.live
  readonly putHandle: SessionCore['putHandle'] = (sessionId, handle) => void this.live.set(sessionId, handle)
  readonly dropHandle: SessionCore['dropHandle'] = (sessionId) => void this.live.delete(sessionId)
  readonly putSession: SessionCore['putSession'] = (info) => {
    this.rows.set(info.id, info)
    this.unsaved.add(info)
  }
  readonly writeSession: SessionCore['writeSession'] = (m, fields) => {
    const before: Record<string, unknown> = { ...m }
    if (Object.entries(fields).some(([name, value]) => !Object.is(before[name], value))) this.unsaved.add(m)
    Object.assign(m, fields)
  }
  readonly saveIfChanged: SessionCore['saveIfChanged'] = (m, save) => {
    if (!this.unsaved.has(m)) return
    save()
    this.unsaved.delete(m)
  }
  readonly dropSession: SessionCore['dropSession'] = (sessionId) => void this.rows.delete(sessionId)
  readonly orderSessions: SessionCore['orderSessions'] = (ids) => {
    const rank = new Map(ids.map((id, i) => [id, i]))
    const sorted = [...this.rows].sort((a, b) => (rank.get(a[0]) ?? 0) - (rank.get(b[0]) ?? 0))
    this.rows.clear()
    for (const [id, m] of sorted) this.rows.set(id, m)
  }

  readonly listSessions = (): SessionInfo[] =>
    [...this.rows.values()].map((s) => {
      const live = this.handles.has(s.id)
      return { ...s, live, agentVersion: live ? (s.agentVersion ?? null) : null }
    })

  sessionInfo(sessionId: string): Readonly<SessionInfo> | undefined {
    return this.rows.get(sessionId)
  }

  readonly isLive = (sessionId: string): boolean => this.live.has(sessionId)

  readonly sessionOf = (sessionId: string): Readonly<SessionInfo> => {
    const m = this.rows.get(sessionId)
    if (!m) throw sessionNotFound(sessionId)
    return m
  }

  readonly requireHandle = (sessionId: string): SessionHandle => {
    const h = this.live.get(sessionId)
    if (!h) throw sessionNotFound(sessionId)
    return h
  }

  assistantId(): string | null {
    let newest: SessionInfo | null = null
    for (const m of this.rows.values()) {
      if (isAssistantRow(m) && (!newest || m.createdAt >= newest.createdAt)) newest = m
    }
    return newest?.id ?? null
  }
}

export class EventsOut {
  private readonly heard: ((e: NormalizedEvent) => void)[] = []
  constructor(private readonly out: (e: NormalizedEvent) => void) {}

  readonly emit = (full: NormalizedEvent): void => {
    const e = withoutToolRecord(full)
    this.out(e)
    for (const listener of this.heard) listener(e)
  }

  readonly hear = (listener: (e: NormalizedEvent) => void): void => {
    this.heard.push(listener)
  }
}
