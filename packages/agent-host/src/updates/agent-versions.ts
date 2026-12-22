import { errorMessage, runsOlderCli, type AgentVersions, type NormalizedEvent, type SessionInfo, type ToolName } from '@cc/protocol'
import type { SessionIdle } from '../idle.js'
import { HOUR_MS } from '../kernel/time-constants.js'
import { raceTimeout } from '../timing.js'

export type VersionSessions = {
  listSessions(): SessionInfo[]
}

type VersionProcesses = {
  sessionIdle(sessionId: string): SessionIdle
  restartSession(sessionId: string): Promise<{ resumed: boolean; reason?: string }>
}

type VersionNotes = {
  noteAgentMoved(sessionId: string, from: string, to: string): void
  noteAgentMoveFailed(sessionId: string, to: string, why: string): void
}

type VersionedTool = { tool: ToolName; installedVersion?: () => Promise<string | null>; update?: () => Promise<string | null>; failed?: (why: string, installed: string | null) => Promise<void> }

export type AgentVersionDeps = {
  tools: () => VersionedTool[]
  sessions: VersionSessions
  processes: VersionProcesses
  notes: VersionNotes
  publish: (status: AgentVersions) => void
  updateEnded?: (tool: ToolName) => Promise<boolean>
  readAutoApply?: () => boolean
  writeAutoApply?: (enabled: boolean) => void
  now?: () => number
  quietMs?: number
}

const CHECK_INTERVAL_MS = 10 * 60 * 1000

const UPDATE_INTERVAL_MS = 6 * HOUR_MS

const START_WAITS_MS = 2 * 60 * 1000

const FOCUS_FRESH_MS = 30 * 1000

const QUIET_MS = 60 * 1000

const MAY_SETTLE: ReadonlySet<NormalizedEvent['type']> = new Set([
  'agent_version',
  'state_change',
  'turn_complete',
  'background_tasks',
  'approval_resolved',
  'question_resolved',
  'limit_reached',
  'error',
  'session_created',
])

export type RestartDecision =
  | { restart: true }
  | { restart: false; why: 'not_live' | 'current' | 'recent' | 'restarting' | Extract<SessionIdle, { idle: false }>['reason'] }

export function restartDecision(input: {
  session: Pick<SessionInfo, 'live' | 'agentVersion'>
  installed: string | null | undefined
  idle: SessionIdle
  quietFor: number
  quietMs: number
}): RestartDecision {
  if (!input.session.live) return { restart: false, why: 'not_live' }
  if (!runsOlderCli(input.session.agentVersion, input.installed)) return { restart: false, why: 'current' }
  if (!input.idle.idle) return { restart: false, why: input.idle.reason }
  if (input.quietFor < input.quietMs) return { restart: false, why: 'recent' }
  return { restart: true }
}

export class AgentVersionService {
  private status: AgentVersions
  private readonly deps: Required<AgentVersionDeps>
  private timers: ReturnType<typeof setInterval>[] = []
  private updating: { tool: ToolName; done: Promise<void> } | null = null
  private stopped = false
  private inFlight: Promise<AgentVersions> | null = null
  private lastEvent = new Map<string, number>()
  private looks = new Map<string, ReturnType<typeof setTimeout>>()
  private restarting = new Set<string>()
  private failedSaid = new Set<string>()
  private readonly since: number

  constructor(deps: AgentVersionDeps) {
    this.deps = {
      updateEnded: async () => false,
      readAutoApply: () => true,
      writeAutoApply: () => {},
      now: Date.now,
      quietMs: QUIET_MS,
      ...deps,
    }
    this.status = { installed: {}, autoApply: this.deps.readAutoApply(), checkedAt: null, notUpdated: {} }
    this.since = this.deps.now()
  }

  current(): AgentVersions {
    return { ...this.status, installed: { ...this.status.installed }, notUpdated: { ...this.status.notUpdated } }
  }

  installedNow(tool: ToolName): string | null {
    return this.status.installed[tool] ?? null
  }

  async readyToStart(tool: ToolName): Promise<void> {
    const leftRunning = async () => {
      if (!(await this.deps.updateEnded(tool))) return
      await this.inFlight
      await this.check(true)
    }
    await raceTimeout(this.updating?.tool === tool ? this.updating.done : leftRunning(), START_WAITS_MS, null).catch(() => {})
  }

  start(): void {
    this.stop()
    this.stopped = false
    void this.check(true)
    void this.updateClis()
    this.timers = [setInterval(() => void this.check(true), CHECK_INTERVAL_MS), setInterval(() => void this.updateClis(), UPDATE_INTERVAL_MS)]
    for (const t of this.timers) t.unref?.()
  }

  stop(): void {
    this.stopped = true
    for (const t of this.timers.splice(0)) clearInterval(t)
    for (const t of this.looks.values()) clearTimeout(t)
    this.looks.clear()
  }

  async check(force: boolean): Promise<AgentVersions> {
    if (this.inFlight) return this.inFlight
    if (!force && this.status.checkedAt !== null && this.deps.now() - this.status.checkedAt < FOCUS_FRESH_MS) return this.current()
    this.inFlight = this.read()
    try {
      return await this.inFlight
    } finally {
      this.inFlight = null
    }
  }

  private async read(): Promise<AgentVersions> {
    const tools = this.deps.tools().filter((t) => t.installedVersion)
    const read = await Promise.all(tools.map(async (t) => [t.tool, await t.installedVersion!().catch(() => null)] as const))
    const installed: Record<string, string | null> = Object.fromEntries(read)
    const moved = (tool: string) => installed[tool] && installed[tool] !== this.status.installed[tool]
    const notUpdated = Object.fromEntries(Object.entries(this.status.notUpdated).filter(([tool]) => !moved(tool)))
    this.status = { ...this.status, installed, notUpdated, checkedAt: this.deps.now() }
    this.deps.publish(this.current())
    if (this.status.autoApply) for (const s of this.deps.sessions.listSessions()) this.lookSoon(s.id)
    return this.current()
  }

  private async updateClis(): Promise<void> {
    if (this.updating) return
    try {
      for (const { tool, update, failed } of this.deps.tools()) {
        if (!update) continue
        if (this.stopped || !this.status.autoApply) return
        const done = this.updateCli(tool, update, failed)
        this.updating = { tool, done }
        await done
      }
    } finally {
      this.updating = null
    }
  }

  private async updateCli(tool: ToolName, update: () => Promise<string | null>, failed: VersionedTool['failed']): Promise<void> {
    const why = await update().catch(errorMessage)
    if (why) console.error(`[agent-versions] ${tool} was not updated: ${why}`)
    await this.inFlight
    await this.check(true)
    const { [tool]: _before, ...others } = this.status.notUpdated
    const reason = this.status.autoApply ? why : null
    this.status = { ...this.status, notUpdated: reason ? { ...others, [tool]: reason } : others }
    this.deps.publish(this.current())
    if (reason && !this.stopped) failed?.(reason, this.installedNow(tool)).catch((e: unknown) => console.error(`[agent-versions] ${tool} was not handed over: ${errorMessage(e)}`))
  }

  setAutoApply(enabled: boolean): AgentVersions {
    if (this.status.autoApply !== enabled) {
      this.status = { ...this.status, autoApply: enabled, notUpdated: {} }
      this.deps.writeAutoApply(enabled)
      this.deps.publish(this.current())
      if (enabled) void this.updateClis()
    }
    if (enabled) for (const s of this.deps.sessions.listSessions()) this.lookSoon(s.id)
    else for (const t of this.looks.values()) clearTimeout(t)
    if (!enabled) this.looks.clear()
    return this.current()
  }

  async applyNow(opts: { keepQuiet?: boolean } = {}): Promise<{ restarted: string[]; busy: string[] }> {
    const restarted: string[] = []
    const busy: string[] = []
    for (const s of this.deps.sessions.listSessions()) {
      const d = this.decide(s, opts.keepQuiet ? this.deps.quietMs : 0)
      if (d.restart) {
        if (await this.restart(s)) restarted.push(s.id)
        else busy.push(s.id)
      } else if (d.why !== 'not_live' && d.why !== 'current') busy.push(s.id)
    }
    return { restarted, busy }
  }

  observe(e: NormalizedEvent): void {
    if (!e.sessionId) return
    this.lastEvent.set(e.sessionId, this.deps.now())
    if (e.type === 'session_deleted') {
      this.lastEvent.delete(e.sessionId)
      const t = this.looks.get(e.sessionId)
      if (t) clearTimeout(t)
      this.looks.delete(e.sessionId)
      return
    }
    if (e.type === 'agent_version') {
      const tool = this.deps.sessions.listSessions().find((s) => s.id === e.sessionId)?.tool
      if (tool && runsOlderCli(this.status.installed[tool], e.version)) void this.check(true)
    }
    if (this.status.autoApply && MAY_SETTLE.has(e.type)) this.lookSoon(e.sessionId)
  }

  private decide(s: SessionInfo, quietMs: number): RestartDecision {
    if (this.restarting.has(s.id)) return { restart: false, why: 'restarting' }
    let idle: SessionIdle
    try {
      idle = this.deps.processes.sessionIdle(s.id)
    } catch {
      return { restart: false, why: 'not_live' }
    }
    return restartDecision({
      session: s,
      installed: this.status.installed[s.tool],
      idle,
      quietFor: this.deps.now() - (this.lastEvent.get(s.id) ?? this.since),
      quietMs,
    })
  }

  private lookSoon(sessionId: string): void {
    const s = this.deps.sessions.listSessions().find((x) => x.id === sessionId)
    if (!s || !s.live || !runsOlderCli(s.agentVersion, this.status.installed[s.tool])) return
    const prev = this.looks.get(sessionId)
    if (prev) clearTimeout(prev)
    const wait = Math.max(0, this.deps.quietMs - (this.deps.now() - (this.lastEvent.get(sessionId) ?? this.since)))
    const t = setTimeout(() => {
      this.looks.delete(sessionId)
      void this.lookNow(sessionId)
    }, wait)
    t.unref?.()
    this.looks.set(sessionId, t)
  }

  private async lookNow(sessionId: string): Promise<void> {
    if (!this.status.autoApply) return
    const s = this.deps.sessions.listSessions().find((x) => x.id === sessionId)
    if (!s) return
    const d = this.decide(s, this.deps.quietMs)
    if (d.restart) await this.restart(s)
    else if (d.why === 'recent') this.lookSoon(sessionId)
  }

  private moveFailed(s: SessionInfo, to: string | null | undefined, why: string): void {
    console.error(`[agent-versions] could not move ${s.id.slice(0, 8)} to ${s.tool} ${to}: ${why}`)
    const key = `${s.id} ${to}`
    if (!to || this.failedSaid.has(key)) return
    this.failedSaid.add(key)
    this.deps.notes.noteAgentMoveFailed(s.id, to, why)
  }

  private async restart(s: SessionInfo): Promise<boolean> {
    const from = s.agentVersion
    const to = this.status.installed[s.tool]
    this.restarting.add(s.id)
    try {
      const r = await this.deps.processes.restartSession(s.id)
      if (!r.resumed) {
        this.moveFailed(s, to, r.reason ?? 'unknown')
        return false
      }
      if (from && to) this.deps.notes.noteAgentMoved(s.id, from, to)
      return true
    } catch (err) {
      this.moveFailed(s, to, (err as Error).message)
      return false
    } finally {
      this.restarting.delete(s.id)
    }
  }
}
