import type { RemoteStartTexts } from '../start-facts.js'
import { randomUUID } from 'node:crypto'
import { presetWithin, readPreset, UNKNOWN_PRESET, type PermissionPreset, displayName, isAssistantKind } from '@cc/protocol'
import type { LinkedProject, LinkedSessions } from '../../kernel/linked-sessions.js'
import type { OrchestratedSession } from '../../kernel/linked-sessions.js'
import { readJsonObjects } from '../../kernel/json.js'
import { agentStartGateError, type AgentStartGateHost } from '../agent-start-gates.js'
import type { SessionCore } from '../session-core.js'
import type { ChildRunResult, StartOpts, StartPlace } from '../ports.js'
import { agentBranch, agentChoice, agentName, distinguishingText, givenAgentName } from '../start-agent.js'
import type { ToolQueries } from '../tool-queries.js'
import type { SessionsModules } from '../other-modules.js'
import { cloneOfOrigin, type PlaceCopy } from './place-copy.js'

/**
 * A child started on a linked machine (#1038), as the hub keeps it: the machine's session (its qualified id) and the session
 * that started it. Kept in the store, so the parent link (its `to: "parent"` mail, its app access) outlives a restart of the hub
 */
export type RemoteAgent = {
  sessionId: string
  callerId: string
  machineId: string
  machine: string
  name: string
  tool: string
  /** The machine's project it works in, by its name there */
  project: string
  /** The branch of the worktree it was started in there, if one */
  worktree?: string
  /** The preset the machine started it under (#1273) */
  preset?: PermissionPreset
  startedAt: number
}

/**
 * A record as a build before #1948 step 6 kept it: what the hub owed the caller of the child's turn (`owed`), and its own reading of whose each
 * turn there was. Read once at startup (`restore`), and dropped
 */
type StoredRemoteAgent = RemoteAgent & { owed?: unknown; whose?: unknown; given?: unknown; queued?: unknown; sent?: unknown; turn?: unknown }
const LEGACY = ['owed', 'whose', 'given', 'queued', 'sent', 'turn'] as const

/** A machine's event as the hub relays it to its windows (qualified, links.ts): only the fields `RemoteAgents.observe` reads */
export type LinkedEvent = { type: string; sessionId?: unknown; machineId?: unknown; to?: unknown }

/**
 * What a child on another machine runs under when its caller's `auto` is not carried (#1038): `ask`. An `auto` caller's is
 * carried only to a machine that takes it (#1273, `AutoThere`), as that machine's own switch says
 */
export const REMOTE_PRESET: PermissionPreset = 'ask'

/**
 * What a child on a linked machine reaches of the sessions (#1038), each member typed by the module that owns it.
 * The sessions wire builds it with getters for its fields (`SessionsModule.parts`), so each is read when used, never kept.
 */
export type RemoteAgentsHost = AgentStartGateHost &
  Pick<SessionCore, 'adapters' | 'emit' | 'meta' | 'store'> &
  Pick<ToolQueries, 'sameModelFor'> & {
    readonly linkedReader: LinkedSessions | null
    readonly remoteTexts: RemoteStartTexts
  }

/** Where a start on a machine makes its child: in a linked project named (the Assistant's), or in a new place of a project here (#2677) */
type Target = { project: LinkedProject } | { placeOf: { id: string; name: string }; copy: Extract<PlaceCopy, { git: string }>; branch: string }

/** The start's own fields a start over the link reads */
type Start = Pick<StartOpts, 'task' | 'tool' | 'model' | 'effort' | 'difficulty' | 'name' | 'lsp'>

/**
 * A start on a linked machine (#1038) and the hub's record of what it started there. create_sub with `machine` makes the child in a new place
 * of the caller's project on that machine (#2677); the Assistant's create in a linked machine's project starts in it. Neither raises a
 * card: a linked machine is the person's own device, so a start that needs none here needs none there (owner 2026-12-12, #2813). Its task goes as mail across the link that needs its reply (design §5).
 * Whose a turn there is, is that machine's to say: nothing here reads the person's own turns on it (#1038, RV13).
 */
export class RemoteAgents {
  private loaded: StoredRemoteAgent[] | null = null

  constructor(
    private readonly host: RemoteAgentsHost,
    private readonly modules: () => Pick<SessionsModules, 'mail' | 'preferences' | 'projects'>,
  ) {}

  private get texts(): RemoteStartTexts {
    return this.host.remoteTexts
  }

  /**
   * At startup: a record a build before #1948 step 6 kept owed its caller the end of the child's turn by the relayed report, which is gone. Its
   * caller is told once, in one notice for all its children, and the old fields are dropped, so no later start tells it again
   */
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

  /** The hub's record of a child on a linked machine, by its qualified id */
  of(sessionId: string): RemoteAgent | undefined {
    return this.records().find((r) => r.sessionId === sessionId)
  }

  /** A child started here on a linked machine, by its name and machine as one name (`MailSessionsHost.linkedChild`) */
  named(sessionId: string): { name: string } | undefined {
    const r = this.of(sessionId)
    return r && { name: displayName(`${r.name} on ${r.machine}`, 120) }
  }

  /**
   * A handoff gave the original's work to `to` (#693): its children on linked machines are the heir's. Returns them, whose mail the handoff moves
   * with the original's (`Handoffs.handOver`)
   */
  moveCaller(from: string, to: string): string[] {
    const moving = this.records().filter((r) => r.callerId === from)
    if (!moving.length) return []
    this.save(this.records().map((r) => (r.callerId === from ? { ...r, callerId: to } : r)))
    for (const r of moving) this.owned(r.sessionId, to)
    return moving.map((r) => r.sessionId)
  }

  /** A start that goes to a linked machine: with `machine`, a new place there of the project placed; else the linked project placed, on its machine */
  async start(callerId: string, opts: Start & { machine?: string }, place: StartPlace): Promise<ChildRunResult> {
    // sessions-across.ts sends a start here only with a machine or a linked project
    return this.startOn(callerId, { ...opts, machine: opts.machine?.trim() || (place.there?.machine ?? '') }, place)
  }

  /** The archive of a session on a linked machine went through: the hub's record of it, if it started it, goes */
  archived(sessionId: string): void {
    this.forget(sessionId)
  }

  private async startOn(callerId: string, opts: Start & { machine: string }, place: StartPlace): Promise<ChildRunResult> {
    const caller = this.host.meta.get(callerId)
    const reader = this.host.linkedReader
    if (!reader) return { ok: false, error: this.texts.noLinks }
    const machine = reader.machineNamed(opts.machine)
    if (!machine) return { ok: false, error: this.texts.noMachineNamed(opts.machine) }
    if (!caller) return { ok: false, error: this.host.startTexts.askerGone }
    // Trust of a project here, checked before anything is asked, as by a local start's first gate
    const gated = place.here && agentStartGateError(this.host, this.modules, callerId, place.here.id)
    if (gated) return { ok: false, error: gated }
    // A project of this computer gets a new place there each time (#2677); one its method cannot copy is refused before anything is asked
    let found: { project: LinkedProject } | { placeOf: { id: string; name: string }; copy: Extract<PlaceCopy, { git: string }> }
    if (place.there) found = { project: place.there }
    else if (place.here) {
      const copy = cloneOfOrigin(await this.modules().projects.files.projectRemote(place.here.id))
      if ('cannot' in copy) return { ok: false, error: this.texts.cannotCopy(machine.name, copy.cannot) }
      // The machine is reached before anything is asked (#1341, #1532): one that is away is answered at once, and only it is waited for
      const away = (await reader.projects({ machineId: machine.id })).away.find((a) => a.machineId === machine.id)
      if (away) return { ok: false, error: this.texts.away(machine.name, away.said) }
      found = { placeOf: place.here, copy }
      // A session in no project has none to make a place of; one whose project is gone is told so, as a local start is
    } else return { ok: false, error: caller.projectId ? this.host.startTexts.startProjectGone(false) : this.texts.machineNeedsProject(isAssistantKind(caller.kind)) }
    // Its work goes as mail (design §5): with no mailbox here, nothing is asked or made
    if (!this.modules().mail.view.linkedMail) return { ok: false, error: this.texts.noMail(machine.name) }
    // What the answers name: the linked project, or for a place the project here it is made of (owner 2026-12-12: every name is P)
    const shown = 'project' in found ? found.project : { ...found.placeOf, defaultTool: this.host.store.projects.listProjects().find((p) => p.id === found.placeOf.id)?.defaultTool ?? null }
    const tool = opts.tool ?? shown.defaultTool ?? caller.tool
    /*
     * The person's model for a difficulty is read here, as for a local child; the machine is not asked for its list. This
     * project's remembered choice gives only a named model's effort (#2265): with no model named, the machine picks. A
     * model named alone meets the person's choices by this host's list, the one Settings → Agents picked them from
     */
    const label = this.host.adapters.get(tool)?.descriptor.label ?? tool
    const remembered = opts.model && place.here ? this.host.store.projects.projectToolDefaults(place.here.id)[tool] : undefined
    const same = await this.host.sameModelFor(opts, tool)
    const { model, effort, fellBack } = agentChoice(
      opts, remembered, this.modules().preferences.store.uiPreferences().agentModels?.[tool], label, this.texts.machinePicks(machine.name), same,
    )
    const given = givenAgentName(opts.name)
    const siblings = [...this.records().filter((r) => r.callerId === callerId).map((r) => r.name), ...[...this.host.meta.values()].filter((s) => s.askedBy === callerId).map((s) => s.name)]
    const basis = given ?? distinguishingText(opts.task, siblings)
    // A place is always a new worktree; create in a linked project takes none
    const target: Target = 'placeOf' in found ? { ...found, branch: agentBranch(basis, randomUUID()) } : found
    const branch = 'branch' in target ? target.branch : undefined
    const name = given ?? agentName(basis)
    // The caller's preset as it is now, after every wait above (#1273), is what the child is to run under: the machine gives it, or `ask` where it does not take `auto`
    return this.makeChild(callerId, opts, { machine, target, tool, ...(name ? { name } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(fellBack ? { fellBack } : {}), ...(branch ? { branch } : {}), preset: this.callerPreset(callerId) }, reader)
  }

  /**
   * The machine's project the child is made in: the linked project named, or a new place of the project here (#2677, `places.make`).
   * A place left with no session (the session's start failed after it) is settled at that machine's next start (`settlePlace`, #2677 D2)
   */
  private async projectThere(target: Target, machine: { id: string; name: string }, reader: LinkedSessions): Promise<{ project: LinkedProject; placeNote?: string } | { error: string }> {
    if ('project' in target) return { project: target.project }
    const { placeOf, copy, branch } = target
    const made = await reader.makePlace(machine.id, { project: { id: placeOf.id, name: placeOf.name }, git: copy.git, branch })
    if ('older' in made) return { error: this.texts.older(machine.name) }
    if (!made.ok) return { error: made.said.fact === 'failed' ? this.texts.cloneFailed(machine.name, copy.key, made.said.cause) : this.texts.notStarted(machine.name, made.said) }
    return { project: made.project, placeNote: this.texts.placeNote(copy.key, branch, made.base) }
  }

  /** The child made on the machine once allowed, and its task sent as mail (`startOn`) */
  private async makeChild(
    callerId: string,
    opts: Start,
    c: {
      machine: { id: string; name: string }; target: Target; tool: string; name?: string; model?: string; effort?: string; branch?: string
      /** A difficulty named with no model set for it on this tool (`agentChoice`, #2350) */
      fellBack?: string
      /** The caller's preset, carried to the machine (#1273) */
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
      // `ask`; the caller's preset carried says `auto` only where the machine takes it (`presetFromHub` there)
      preset: REMOTE_PRESET,
      callerPreset: c.preset,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    })
    if (!made.ok) return { ok: false, error: this.texts.notMade(tool, machine.name, made.said) }
    // A caller whose own preset fell below the child's while the machine made it: the child is archived unstarted (no task was sent), never above its caller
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
    // Its row came to the windows before the hub knew whose it is: now it names the caller as its `askedBy`, and the caller points to it (#1038, #1416)
    this.owned(rec.sessionId, callerId)
    const mail = this.modules().mail.view.linkedMail
    if (!mail) return { ok: false, error: this.texts.noMail(machine.name) }
    const sent = await mail.send(callerId, rec.sessionId, opts.task)
    // Its error as it is: the session stays, the caller's child (owner 12-05 Q2)
    if (!sent.ok) return { ok: false, error: this.texts.taskRefused(sent.said) }
    const notes = [
      fellBack ?? '',
      // What its place holds (#2677)
      at.placeNote ?? '',
      model || effort ? this.texts.modelUnchecked(machine.name, model, effort) : '',
      opts.lsp ? this.texts.lspNotPassed(machine.name) : '',
      // An `auto` caller's child as the machine says it started it: `auto` there, or `ask` where its switch does not take it (#1273); a machine that says no preset is not blamed on its switch
      c.preset === 'auto' && made.preset ? this.texts.autoNote(machine.name, made.preset === 'auto' ? { auto: true } : { auto: false, withheld: 'machine_off' }) : '',
    ].filter(Boolean).join('; ')
    return { ok: true, state: 'working', sessionId: rec.sessionId, sessionName: rec.name, tool: rec.tool, taskMail: sent.messageId, ...(notes ? { notice: notes } : {}) }
  }

  /**
   * A linked machine's event (`LinkedHost.observeLinked`): its link up again (or the machine removed), when a child gone from it is forgotten; a
   * child deleted there, which is forgotten
   */
  observe(e: LinkedEvent): void {
    if (e.type === 'machine_resync') return void this.caughtUp(e.machineId)
    if (e.type !== 'session_deleted' || typeof e.sessionId !== 'string' || !this.of(e.sessionId)) return
    this.forget(e.sessionId)
  }

  /** Whether the child is no longer anywhere (#1038): its machine removed from Centralu, or the machine's sessions do not have it */
  private gone(rec: RemoteAgent, reader: LinkedSessions, listed: readonly OrchestratedSession[]): boolean {
    if (!reader.machineLinked(rec.machineId)) return true
    return !listed.some((s) => s.sessionId === rec.sessionId)
  }

  /** A machine's link is up again, or the machine was removed (the hub's resync of it): a child gone from it is forgotten (#1038) */
  private async caughtUp(machineId: unknown): Promise<void> {
    const reader = this.host.linkedReader
    if (!reader || typeof machineId !== 'string') return
    const mine = this.records().filter((r) => r.machineId === machineId)
    if (!mine.length) return
    const listed = await reader.list().catch(() => null)
    for (const rec of mine) if (listed && this.gone(rec, reader, listed)) this.forget(rec.sessionId)
  }

  /**
   * Tells the windows whose child a machine's session is now (#1038): the links name the parent in its rows from here
   * on (`LinkDeps.ownerOf`), and this moves a row the windows hold already
   */
  private owned(sessionId: string, askedBy: string | null): void {
    this.host.emit({ type: 'session_owner', sessionId, askedBy, parentSessionId: null })
  }

  private records(): StoredRemoteAgent[] {
    // A preset an older build stored (`safe`, `normal`, `edits`) or a newer one's is read as this build reads any (`readPreset`)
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

  /**
   * The child is gone from the machine: its record goes. A machine removed from Centralu sends nothing back any more, so the replies the child owed
   * end here, and their senders are told (W19); one deleted there ends them there, and that crosses back by the receipts
   */
  private forget(sessionId: string): void {
    const rec = this.of(sessionId)
    if (!rec) return
    this.save(this.records().filter((r) => r.sessionId !== sessionId))
    const reader = this.host.linkedReader
    if (reader && !reader.machineLinked(rec.machineId)) this.modules().mail.view.linkedMail?.gone(sessionId)
  }

  /** The caller's preset as it is now; `UNKNOWN_PRESET` for one gone, so nothing is decided on a preset no one has */
  private callerPreset(callerId: string): PermissionPreset {
    return this.host.meta.get(callerId)?.permissionPreset ?? UNKNOWN_PRESET
  }
}
