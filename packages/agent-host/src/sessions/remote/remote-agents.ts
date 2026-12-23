import type { RemoteStartTexts, StartTexts } from '../start-facts.js'
import { randomUUID } from 'node:crypto'
import { presetWithin, readPreset, UNKNOWN_PRESET, type PermissionPreset, displayName, isAssistantKind } from '@cc/protocol'
import type { LinkedProject, LinkedSessions } from '../../kernel/linked-sessions.js'
import type { OrchestratedSession } from '../../kernel/linked-sessions.js'
import { readJsonObjects } from '../../kernel/json.js'
import { agentStartGateError } from '../agent-start-gates.js'
import type { HostValues, SessionCore } from '../session-core.js'
import type { AskedStart, ChildRunResult, StartOpts, StartPlace } from '../ports.js'
import { agentBranch, agentChoice, agentName, distinguishingText, givenAgentName } from '../start-agent.js'
import type { ToolQueries } from '../tool-queries.js'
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
  worktree?: string
  preset?: PermissionPreset
  startedAt: number
}

type StoredRemoteAgent = RemoteAgent & { owed?: unknown; whose?: unknown; given?: unknown; queued?: unknown; sent?: unknown; turn?: unknown }
const LEGACY = ['owed', 'whose', 'given', 'queued', 'sent', 'turn'] as const

export type LinkedEvent = { type: string; sessionId?: unknown; machineId?: unknown; to?: unknown }

export const REMOTE_PRESET: PermissionPreset = 'ask'

export type RemoteAgentsHost = Pick<SessionCore, 'adapters' | 'emit' | 'meta' | 'store'> & Pick<HostValues, 'linkedReader'> & { readonly remoteTexts: RemoteStartTexts; readonly startTexts: StartTexts }

export type RemoteAgentsOwn = {
  readonly toolQueries: Pick<ToolQueries, 'sameModelFor'>
}

type Target = { project: LinkedProject } | { placeOf: { id: string; name: string }; copy: Extract<PlaceCopy, { git: string }>; branch: string }

type Start = Pick<StartOpts, 'task' | 'tool' | 'model' | 'effort' | 'difficulty' | 'name' | 'lsp'> & AskedStart

export class RemoteAgents {
  private loaded: StoredRemoteAgent[] | null = null

  constructor(
    private readonly host: RemoteAgentsHost,
    private readonly own: () => RemoteAgentsOwn,
    private readonly modules: () => Pick<SessionsModules, 'mail' | 'preferences' | 'projects'>,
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

  moveCaller(from: string, to: string): string[] {
    const moving = this.records().filter((r) => r.callerId === from)
    if (!moving.length) return []
    this.save(this.records().map((r) => (r.callerId === from ? { ...r, callerId: to } : r)))
    for (const r of moving) this.owned(r.sessionId, to)
    return moving.map((r) => r.sessionId)
  }

  async start(callerId: string, opts: Start & { machine?: string }, place: StartPlace): Promise<ChildRunResult> {
    return this.startOn(callerId, { ...opts, machine: opts.machine?.trim() || (place.there?.machine ?? '') }, place)
  }

  archived(sessionId: string): void {
    this.forget(sessionId)
  }

  private async startOn(callerId: string, opts: Start & { machine: string }, place: StartPlace): Promise<ChildRunResult> {
    const caller = this.host.meta.get(callerId)
    const reader = this.host.linkedReader()
    if (!reader) return { ok: false, error: this.texts.noLinks }
    const machine = reader.machineNamed(opts.machine)
    if (!machine) return { ok: false, error: this.texts.noMachineNamed(opts.machine) }
    if (!caller) return { ok: false, error: this.host.startTexts.askerGone }
    const gated = place.here && agentStartGateError(this.host, this.modules, callerId, place.here.id)
    if (gated) return { ok: false, error: gated }
    let found: { project: LinkedProject } | { placeOf: { id: string; name: string }; copy: Extract<PlaceCopy, { git: string }> }
    if (place.there) found = { project: place.there }
    else if (place.here) {
      const copy = cloneOfOrigin(await this.modules().projects.files.projectRemote(place.here.id))
      if ('cannot' in copy) return { ok: false, error: this.texts.cannotCopy(machine.name, copy.cannot) }
      const away = (await reader.projects({ machineId: machine.id })).away.find((a) => a.machineId === machine.id)
      if (away) return { ok: false, error: this.texts.away(machine.name, away.said) }
      found = { placeOf: place.here, copy }
    } else return { ok: false, error: caller.projectId ? this.host.startTexts.startProjectGone(false) : this.texts.machineNeedsProject(isAssistantKind(caller.kind)) }
    if (!this.modules().mail.view.linkedMail) return { ok: false, error: this.texts.noMail(machine.name) }
    const shown = 'project' in found ? found.project : { ...found.placeOf, defaultTool: this.host.store.projects.listProjects().find((p) => p.id === found.placeOf.id)?.defaultTool ?? null }
    const tool = opts.tool ?? shown.defaultTool ?? caller.tool
    const label = this.host.adapters.get(tool)?.descriptor.label ?? tool
    const remembered = opts.model && place.here ? this.host.store.projects.projectToolDefaults(place.here.id)[tool] : undefined
    const same = await this.own().toolQueries.sameModelFor(opts, tool)
    const { model, effort, fellBack } = agentChoice(
      opts, remembered, this.modules().preferences.store.uiPreferences().agentModels?.[tool], label, this.texts.machinePicks(machine.name), same,
    )
    const given = givenAgentName(opts.name)
    const siblings = [...this.records().filter((r) => r.callerId === callerId).map((r) => r.name), ...[...this.host.meta.values()].filter((s) => s.askedBy === callerId).map((s) => s.name)]
    const basis = given ?? distinguishingText(opts.task, siblings)
    const target: Target = 'placeOf' in found ? { ...found, branch: agentBranch(basis, randomUUID()) } : found
    const branch = 'branch' in target ? target.branch : undefined
    const name = given ?? agentName(basis)
    return this.makeChild(callerId, opts, { machine, target, tool, ...(name ? { name } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(fellBack ? { fellBack } : {}), ...(branch ? { branch } : {}), preset: this.callerPreset(callerId) }, reader)
  }

  private async projectThere(target: Target, machine: { id: string; name: string }, reader: LinkedSessions): Promise<{ project: LinkedProject; placeNote?: string } | { error: string }> {
    if ('project' in target) return { project: target.project }
    const { placeOf, copy, branch } = target
    const made = await reader.makePlace(machine.id, { project: { id: placeOf.id, name: placeOf.name }, git: copy.git, branch })
    if ('older' in made) return { error: this.texts.older(machine.name) }
    if (!made.ok) return { error: made.said.fact === 'failed' ? this.texts.cloneFailed(machine.name, copy.key, made.said.cause) : this.texts.notStarted(machine.name, made.said) }
    return { project: made.project, placeNote: this.texts.placeNote(copy.key, branch, made.base) }
  }

  private async makeChild(
    callerId: string,
    opts: Start,
    c: {
      machine: { id: string; name: string }; target: Target; tool: string; name?: string; model?: string; effort?: string; branch?: string
      fellBack?: string
      preset: PermissionPreset
    },
    reader: LinkedSessions,
  ): Promise<ChildRunResult> {
    const { machine, tool, name, model, effort, fellBack, branch } = c
    const at = await this.projectThere(c.target, machine, reader)
    if ('error' in at) return { ok: false, error: at.error }
    const made = await reader.createSession(at.project, {
      tool: tool,
      ...(name ? { name } : {}),
      preset: REMOTE_PRESET,
      callerPreset: c.preset,
      ...(opts.startTexts ? { startTexts: opts.startTexts } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    })
    if (!made.ok) return { ok: false, error: this.texts.notMade(tool, machine.name, made.said) }
    const childPreset: PermissionPreset = made.preset ?? REMOTE_PRESET
    const now = this.callerPreset(callerId)
    if (!presetWithin(childPreset, now)) {
      const gone = await reader.deleteSession(made.sessionId)
      return { ok: false, error: this.texts.madeAbove({ machine: machine.name, name: made.name, now, preset: childPreset, ...(gone.ok ? {} : { kept: 'said' in gone ? gone.said : { fact: 'refused', computer: machine.name, why: 'starred' } }) }) }
    }
    const rec: RemoteAgent = {
      sessionId: made.sessionId, callerId, machineId: machine.id, machine: machine.name, name: made.name, tool,
      project: at.project.name, ...(branch ? { worktree: branch } : {}), startedAt: Date.now(), preset: childPreset,
    }
    this.save([...this.records(), rec])
    this.owned(rec.sessionId, callerId)
    const mail = this.modules().mail.view.linkedMail
    if (!mail) return { ok: false, error: this.texts.noMail(machine.name) }
    const sent = await mail.send(callerId, rec.sessionId, opts.task)
    if (!sent.ok) return { ok: false, error: this.texts.taskRefused(sent.said) }
    const notes = [
      fellBack ?? '',
      at.placeNote ?? '',
      model || effort ? this.texts.modelUnchecked(machine.name, model, effort) : '',
      opts.lsp ? this.texts.lspNotPassed(machine.name) : '',
      c.preset === 'auto' && made.preset ? this.texts.autoNote(machine.name, made.preset === 'auto' ? { auto: true } : { auto: false, withheld: 'machine_off' }) : '',
    ].filter(Boolean).join('; ')
    return { ok: true, state: 'working', sessionId: rec.sessionId, sessionName: rec.name, tool: rec.tool, taskMail: sent.messageId, ...(notes ? { notice: notes } : {}) }
  }

  observe(e: LinkedEvent): void {
    if (e.type === 'machine_resync') return void this.caughtUp(e.machineId)
    if (e.type !== 'session_deleted' || typeof e.sessionId !== 'string' || !this.of(e.sessionId)) return
    this.forget(e.sessionId)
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
    ).map((r) => (r.preset === undefined ? r : { ...r, preset: readPreset(r.preset) }))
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

  private callerPreset(callerId: string): PermissionPreset {
    return this.host.meta.get(callerId)?.permissionPreset ?? UNKNOWN_PRESET
  }
}
