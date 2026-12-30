import type { RemoteStartTexts, StartTexts } from '../start-facts.js'
import { displayName, isAssistantKind, type SessionInfo, type StartForHubParams } from '@cc/protocol'
import type { LinkedSessions } from '../../kernel/linked-sessions.js'
import type { OrchestratedSession } from '../../kernel/linked-sessions.js'
import { readJsonObjects } from '../../kernel/json.js'
import { agentStartGateError } from '../agent-start-gates.js'
import type { HostValues, SessionCore } from '../session-core.js'
import type { AskedStart, ChildRunResult, StartOpts, StartPlace } from '../ports.js'
import type { ToolRegistry } from '../tool-registry.js'
import type { SessionsModules } from '../other-modules.js'
import { cloneOfOrigin, type PlaceCopy } from './place-copy.js'

export type RemoteAgent = {
  sessionId: string
  callerId: string
  machineId: string
  machine: string
  name: string
  tool: string
  project: string
  startedAt: number
}

type StoredRemoteAgent = RemoteAgent & { owed?: unknown; whose?: unknown; given?: unknown; queued?: unknown; sent?: unknown; turn?: unknown }
const LEGACY = ['owed', 'whose', 'given', 'queued', 'sent', 'turn'] as const

export type LinkedEvent = { type: string; sessionId?: unknown; machineId?: unknown; to?: unknown; fromSessionId?: unknown }

export type RemoteAgentsHost = Pick<SessionCore, 'emit' | 'meta' | 'store'> & Pick<HostValues, 'linkedReader'> & { readonly remoteTexts: RemoteStartTexts; readonly startTexts: StartTexts }

export type RemoteAgentsOwn = {
  readonly toolRegistry: Pick<ToolRegistry, 'defaultToolFor'>
}

type Start = Pick<StartOpts, 'task' | 'tool' | 'model' | 'effort' | 'difficulty' | 'name' | 'lsp'> & AskedStart

export class RemoteAgents {
  private loaded: StoredRemoteAgent[] | null = null

  constructor(
    private readonly host: RemoteAgentsHost,
    private readonly own: () => RemoteAgentsOwn,
    private readonly modules: () => Pick<SessionsModules, 'mail' | 'projects'>,
  ) {}

  private get texts(): RemoteStartTexts {
    return this.host.remoteTexts
  }

  restore(): void {
    const stored = this.records()
    if (!stored.some((r) => LEGACY.some((k) => k in r))) return
    const lost = new Map<string, Parameters<RemoteStartTexts['legacy']>[0][number][]>()
    for (const r of stored) {
      const held = Array.isArray(r.queued) ? r.queued.length : 0
      if ((r.owed === undefined && !held) || !this.host.meta.has(r.callerId)) continue
      lost.set(r.callerId, [...(lost.get(r.callerId) ?? []), { name: r.name, machine: r.machine, sessionId: r.sessionId, owed: r.owed !== undefined, held }])
    }
    for (const [callerId, children] of lost) this.modules().mail.view.notice(callerId, this.texts.legacy(children))
    this.save(stored.map(({ owed: _o, whose: _w, given: _g, queued: _q, sent: _s, turn: _t, ...r }) => r))
  }

  of(sessionId: string): RemoteAgent | undefined {
    return this.records().find((r) => r.sessionId === sessionId)
  }

  named(sessionId: string): { name: string } | undefined {
    const r = this.of(sessionId)
    return r && { name: displayName(`${r.name} on ${r.machine}`, 120) }
  }

  childrenOf(callerId: string): SessionInfo[] {
    const reader = this.host.linkedReader()
    return this.records().flatMap((r) => {
      const row = r.callerId === callerId ? reader?.sessionRow(r.sessionId) : null
      return row ? [{ ...row, name: displayName(`${row.name} on ${r.machine}`, 120) }] : []
    })
  }

  moveCaller(from: string, to: string): string[] {
    const moving = this.records().filter((r) => r.callerId === from)
    if (!moving.length) return []
    this.save(this.records().map((r) => (r.callerId === from ? { ...r, callerId: to } : r)))
    for (const r of moving) this.owned(r.sessionId, to)
    return moving.map((r) => r.sessionId)
  }

  archived(sessionId: string): void {
    this.forget(sessionId)
  }

  async start(callerId: string, opts: Start & { machine?: string }, place: StartPlace): Promise<ChildRunResult> {
    const refused = (error: string): ChildRunResult => ({ ok: false, error })
    const caller = this.host.meta.get(callerId)
    const reader = this.host.linkedReader()
    if (!reader) return refused(this.texts.noLinks)
    const named = opts.machine?.trim() || (place.there?.machine ?? '')
    const machine = reader.machineNamed(named)
    if (!machine) return refused(this.texts.noMachineNamed(named))
    if (!caller) return refused(this.host.startTexts.askerGone)
    const gated = place.here && agentStartGateError(this.host, this.modules, callerId, place.here.id)
    if (gated) return refused(gated)
    const where = place.there ? { projectId: place.there.id } : place.here ? await this.placeOf(place.here, caller) : null
    if (!where) return refused(caller.projectId ? this.host.startTexts.startProjectGone(false) : this.texts.machineNeedsProject(isAssistantKind(caller.kind)))
    if ('cannot' in where) return refused(this.texts.cannotCopy(machine.name, where.cannot))
    const mail = this.modules().mail.view.linkedMail
    if (!mail) return refused(this.texts.noMail(machine.name))
    const { task, tool, model, effort, difficulty, lsp, name } = opts
    const siblings = [...this.records().filter((r) => r.callerId === callerId), ...[...this.host.meta.values()].filter((s) => s.askedBy === callerId)].map((s) => s.name)
    const made = await reader.startAgent(machine.id, {
      where,
      asked: { task, tool, model, effort, difficulty, lsp, name },
      caller: { tool: caller.tool, siblings, assistant: isAssistantKind(caller.kind) },
      ...(place.here && place.here.id === caller.projectId && caller.level ? { level: caller.level + 1 } : {}),
      startTexts: opts.startTexts ?? [],
    })
    if (!made.ok) return refused(this.texts.notStarted(made.said))
    const { sessionId, note } = made
    this.save([...this.records(), { sessionId, callerId, machineId: machine.id, machine: machine.name, name: made.name, tool: made.tool, project: (place.there ?? place.here)?.name ?? '', startedAt: Date.now() }])
    this.owned(sessionId, callerId)
    const sent = await mail.send(callerId, sessionId, task)
    if (!sent.ok) return refused(this.texts.taskRefused(sent.said))
    return { ok: true, state: 'working', sessionId, sessionName: made.name, tool: made.tool, taskMail: sent.messageId, ...(note ? { notice: note } : {}) }
  }

  private async placeOf(project: { id: string; name: string }, caller: Readonly<SessionInfo>): Promise<StartForHubParams['where'] | Extract<PlaceCopy, { cannot: unknown }>> {
    const copy = cloneOfOrigin(await this.modules().projects.files.projectRemote(project.id))
    if ('cannot' in copy) return copy
    const { projects } = this.host.store
    const callerBranch = project.id === caller.projectId ? caller.worktree?.branch : undefined
    const trunk = projects.worktreeTrunk(project.id) ?? undefined
    const settings = { defaultTool: this.own().toolRegistry.defaultToolFor(project.id), defaultModels: projects.projectToolDefaults(project.id), worktreeSetup: projects.worktreeSetup(project.id) }
    return { place: { project, git: copy.git, callerBranch, trunk, settings } }
  }

  observe(e: LinkedEvent): void {
    if (e.type === 'machine_resync') return void this.caughtUp(e.machineId)
    if (e.type === 'handoff') return this.handedOff(e.fromSessionId, e.sessionId)
    if (e.type !== 'session_deleted' || typeof e.sessionId !== 'string' || !this.of(e.sessionId)) return
    this.forget(e.sessionId)
  }

  private handedOff(from: unknown, to: unknown): void {
    const rec = typeof from === 'string' ? this.of(from) : undefined
    const heir = rec && typeof to === 'string' ? this.host.linkedReader()?.sessionRow(to) : null
    if (!rec || !heir?.startedFromHub) return
    this.save([...this.records(), { ...rec, sessionId: heir.id, tool: heir.tool, startedAt: Date.now() }])
    this.owned(heir.id, rec.callerId)
  }

  private gone(rec: RemoteAgent, reader: LinkedSessions, listed: readonly OrchestratedSession[]): boolean {
    if (!reader.machineLinked(rec.machineId)) return true
    return !listed.some((s) => s.sessionId === rec.sessionId)
  }

  private async caughtUp(machineId: unknown): Promise<void> {
    const reader = this.host.linkedReader()
    if (!reader || typeof machineId !== 'string') return
    const mine = this.records().filter((r) => r.machineId === machineId)
    if (!mine.length) return
    const listed = await reader.list().catch(() => null)
    for (const rec of mine) if (listed && this.gone(rec, reader, listed)) this.forget(rec.sessionId)
  }

  private owned(sessionId: string, askedBy: string | null): void {
    this.host.emit({ type: 'session_owner', sessionId, askedBy, parentSessionId: null })
  }

  private records(): StoredRemoteAgent[] {
    this.loaded ??= readJsonObjects<StoredRemoteAgent>(
      this.host.store.settings.remoteAgents(),
      (x) => typeof x.sessionId === 'string' && typeof x.callerId === 'string' && typeof x.machineId === 'string',
    )
    return this.loaded
  }

  private save(list: StoredRemoteAgent[]): void {
    this.loaded = list
    this.host.store.settings.setRemoteAgents(list)
  }

  private forget(sessionId: string): void {
    const rec = this.of(sessionId)
    if (!rec) return
    this.save(this.records().filter((r) => r.sessionId !== sessionId))
    const reader = this.host.linkedReader()
    if (reader && !reader.machineLinked(rec.machineId)) this.modules().mail.view.linkedMail?.gone(sessionId)
  }
}
