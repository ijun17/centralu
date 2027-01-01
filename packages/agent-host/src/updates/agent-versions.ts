import { errorMessage, runsOlderCli, type AgentVersions, type NormalizedEvent, type SessionInfo, type ToolName } from '@cc/protocol'
import type { SessionIdle } from '../idle.js'
import { HOUR_MS } from '../kernel/time-constants.js'
import { CliUpdateRounds, type UpdatedTool } from './cli-update-rounds.js'
import { MAY_SETTLE, restartDecision, type RestartDecision } from './restart-decision.js'

export type VersionSessions = {
  listSessions(): SessionInfo[]
}

type VersionProcesses = {
  sessionIdle(sessionId: string): SessionIdle
  inputQueued(sessionId: string): boolean
  restartSession(sessionId: string): Promise<{ resumed: boolean; reason?: string }>
}

type VersionNotes = {
  noteAgentMoved(sessionId: string, from: string, to: string): void
  noteAgentMoveFailed(sessionId: string, to: string, why: string): void
}

type VersionedTool = UpdatedTool & { installedVersion?: () => Promise<string | null> }

export type AgentVersionDeps = {
  tools: () => VersionedTool[]
  sessions: VersionSessions
  processes: VersionProcesses
  notes: VersionNotes
  publish: (status: AgentVersions) => void
  updateEnded?: (tool: ToolName) => Promise<boolean>
  readAutoApply?: () => boolean
  now?: () => number
  quietMs?: number
}

const CHECK_INTERVAL_MS = 10 * 60 * 1000

const UPDATE_INTERVAL_MS = 6 * HOUR_MS

const FOCUS_FRESH_MS = 30 * 1000

const QUIET_MS = 60 * 1000

type Move = { to: string; restarting: boolean; failed: boolean }

export class AgentVersionService {
  private status: AgentVersions
  private readonly deps: Required<AgentVersionDeps>
  private timers: ReturnType<typeof setInterval>[] = []
  private readonly rounds: CliUpdateRounds
  private stopped = false
  private inFlight: Promise<AgentVersions> | null = null
  private lastEvent = new Map<string, number>()
  private looks = new Map<string, ReturnType<typeof setTimeout>>()
  private moves = new Map<string, Move>()
  private readonly since: number

  constructor(deps: AgentVersionDeps) {
    this.deps = {
      updateEnded: async () => false,
      readAutoApply: () => true,
      now: Date.now,
      quietMs: QUIET_MS,
      ...deps,
    }
    this.status = { installed: {}, autoApply: this.deps.readAutoApply(), checkedAt: null, notUpdated: {} }
    this.since = this.deps.now()
    this.rounds = new CliUpdateRounds({ tools: deps.tools, on: () => !this.stopped && this.status.autoApply, ended: (tool, why) => this.cliUpdateEnded(tool, why) })
  }

  current(): AgentVersions {
    return { ...this.status, installed: { ...this.status.installed }, notUpdated: { ...this.status.notUpdated } }
  }

  installedNow(tool: ToolName): string | null {
    return this.status.installed[tool] ?? null
  }

  readyToStart(tool: ToolName): Promise<void> {
    return this.rounds.ended(tool, async () => {
      if (!(await this.deps.updateEnded(tool))) return
      await this.inFlight
      await this.check(true)
    })
  }

  start(): void {
    this.stop()
    this.stopped = false
    void this.check(true)
    void this.rounds.run()
    const oneRuns = () => this.deps.sessions.listSessions().some((s) => s.live)
    this.timers = [setInterval(() => void (oneRuns() && this.check(true)), CHECK_INTERVAL_MS), setInterval(() => void this.rounds.run(), UPDATE_INTERVAL_MS)]
    for (const t of this.timers) t.unref?.()
  }

  stop(): void {
    this.stopped = true
    for (const t of this.timers.splice(0)) clearInterval(t)
    this.dropLooks()
  }

  private dropLooks(): void {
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

  private async cliUpdateEnded(tool: ToolName, why: string | null): Promise<string | null> {
    await this.inFlight
    await this.check(true)
    const { [tool]: _before, ...others } = this.status.notUpdated
    this.status = { ...this.status, notUpdated: why && this.status.autoApply ? { ...others, [tool]: why } : others }
    this.deps.publish(this.current())
    return this.installedNow(tool)
  }

  private followSetting(): void {
    const enabled = this.deps.readAutoApply()
    if (this.status.autoApply === enabled) return
    this.status = { ...this.status, autoApply: enabled, notUpdated: {} }
    this.deps.publish(this.current())
    if (!enabled) return this.dropLooks()
    void this.rounds.run()
    for (const s of this.deps.sessions.listSessions()) this.lookSoon(s.id)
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
    if (e.type === 'prefs_changed') this.followSetting()
    if (!e.sessionId) return
    this.lastEvent.set(e.sessionId, this.deps.now())
    if (e.type === 'session_deleted') {
      this.lastEvent.delete(e.sessionId)
      clearTimeout(this.looks.get(e.sessionId))
      this.looks.delete(e.sessionId)
      this.moves.delete(e.sessionId)
      return
    }
    if (e.type === 'agent_version') {
      const s = this.sessionOf(e.sessionId)
      const to = s && this.status.installed[s.tool]
      if (runsOlderCli(to, e.version)) void this.check(true)
      if (to && runsOlderCli(e.version, to)) this.moveFailed(s, to, `its new process still reports ${e.version}`)
    }
    if (this.status.autoApply && MAY_SETTLE.has(e.type)) this.lookSoon(e.sessionId)
  }

  private sessionOf(id: string): SessionInfo | undefined {
    return this.deps.sessions.listSessions().find((s) => s.id === id)
  }

  private decide(s: SessionInfo, quietMs: number): RestartDecision {
    if (this.moves.get(s.id)?.restarting) return { restart: false, why: 'restarting' }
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
      queued: this.deps.processes.inputQueued(s.id),
      quietFor: this.deps.now() - (this.lastEvent.get(s.id) ?? this.since),
      quietMs,
    })
  }

  private lookSoon(sessionId: string): void {
    const s = this.sessionOf(sessionId)
    if (!s?.live || !runsOlderCli(s.agentVersion, this.status.installed[s.tool])) return
    clearTimeout(this.looks.get(sessionId))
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
    const s = this.sessionOf(sessionId)
    const last = this.moves.get(sessionId)
    if (!s || (last?.failed && last.to === this.status.installed[s.tool])) return
    const d = this.decide(s, this.deps.quietMs)
    if (d.restart) await this.restart(s)
    else if (d.why === 'recent') this.lookSoon(sessionId)
  }

  private moveFailed(s: SessionInfo, to: string, why: string): void {
    const move = this.moves.get(s.id)
    if (move?.to !== to || move.failed) return
    move.failed = true
    console.error(`[agent-versions] could not move ${s.id.slice(0, 8)} to ${s.tool} ${to}: ${why}`)
    this.deps.notes.noteAgentMoveFailed(s.id, to, why)
  }

  private async restart(s: SessionInfo): Promise<boolean> {
    const from = s.agentVersion
    const to = this.status.installed[s.tool]
    if (!from || !to) return false
    const move = { to, restarting: true, failed: false }
    this.moves.set(s.id, move)
    const r = await this.deps.processes.restartSession(s.id).catch((err: unknown) => ({ resumed: false, reason: errorMessage(err) }))
    move.restarting = false
    if (!r.resumed) this.moveFailed(s, to, r.reason ?? 'unknown')
    const moved = r.resumed && !move.failed
    if (moved) this.deps.notes.noteAgentMoved(s.id, from, to)
    return moved
  }
}
