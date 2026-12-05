import { taskMailOf } from './start-facts.js'
import { randomUUID } from 'node:crypto'
import { gitRemoteKey, type ApprovalDetail, type PermissionPreset, oneLineText } from '@cc/protocol'
import type { ChildRunResult, LinkedProject, LinkedSessions, OrchestratedSession } from '../adapters/contract.js'
import { NOT_CONNECTED, NOT_REACHABLE } from '../adapters/contract.js'
import { readJsonObjects } from '../dev-services/store/json.js'
import { agentStartGateError } from './agent-start-gates.js'
import { taskLine } from './ask-project.js'
import type { DelegationHost } from './delegation-host.js'
import type { AcrossFact } from '../mail/across-core.js'
import type { LinkedEvent } from './linked-reports.js'
import type { StartOpts, StartPlace } from './ports.js'
import { agentBranch, agentChoice, agentName, distinguishingText, givenAgentName, lowestPreset, presetWithin } from './start-agent.js'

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

/** Where the hub keeps its children on linked machines: one app setting, so an older build leaves it alone */
export const REMOTE_AGENTS_KEY = 'remote_agents'

/**
 * What a machine says of an `auto` caller's child (#1273, `LinkedSessions.hubAuto`): `auto`, it runs under `auto` there
 * too and no card is raised; otherwise it runs under `normal` (its switch is off)
 */
export type AutoThere = { auto: true } | { auto: false; withheld: 'machine_off' }

/**
 * The most a child on another machine runs under when its caller's `auto` is not carried (#1038): `normal`. An `auto`
 * caller's is carried only to a machine that takes it (#1273, `AutoThere`), as that machine's own switch says
 */
export const remotePreset = (caller: PermissionPreset): PermissionPreset => (presetWithin(caller, 'normal') ? caller : 'normal')

/**
 * The caller's preset as `fromHub` carries it (#1273). The machine reads only `auto` from it; `edits` (#1525) goes as `normal`,
 * since a machine from before it refuses a whole start for a value it does not know
 */
export const carriedPreset = (caller: PermissionPreset): PermissionPreset => (caller === 'auto' ? 'auto' : remotePreset(caller))

/** A start over the link, as facts: its refusals and the notes on a start that went, which the MCP module words (tools/remote-texts.ts) */
export type RemoteStartTexts = {
  /** Records a build before #1948 step 6 kept: the caller is told once what of them was lost */
  legacy(lost: readonly { name: string; machine: string; sessionId: string; owed: boolean; held: number }[]): string
  /** A start on a machine names no project there: neither one given nor the caller's own (owner question, S3-18) */
  machineNeedsProject: string
  noLinks: string
  noMachineNamed(machine: string): string
  noMail(machine: string): string
  stillConnecting(machine: string): string
  olderThere(machine: string): string
  autoUnknown(machine: string, said: AcrossFact): string
  denied(machine: string): string
  withdrawn: string
  /** The caller's preset fell below the child's while the card stood */
  lowered(now: PermissionPreset, preset: PermissionPreset, machine: string): string
  notMade(tool: string, machine: string, said: AcrossFact): string
  /** A call the start needed on the machine (its project's origin, the session made in a project there) did not go */
  notStarted(machine: string, said: AcrossFact): string
  /** Made there and archived unstarted: the caller's preset fell (`now`), or the machine's auto switch went off; `kept`: why it could not be archived */
  madeAbove(o: { machine: string; name: string; now?: PermissionPreset; preset: PermissionPreset; kept?: AcrossFact }): string
  modelUnchecked(machine: string, model?: string, effort?: string): string
  lspNotPassed(machine: string): string
  autoNote(machine: string, there: AutoThere): string
  /** What a machine picks when no model is settled here (`agentChoice`) */
  machinePicks(machine: string): string
  /** No checkout of the project can be told apart: it has no origin (`local`: its origin is a folder) */
  noOrigin(machine: string, local: boolean): string
  severalCheckouts(machine: string, key: string, names: readonly string[]): string
  /** `projects`: the machine's projects with their origin as shown, or null when not read */
  noCheckout(machine: string, key: string, projects: readonly { name: string; origin: string | null | undefined }[]): string
  /** The machine cannot be asked (`why`: NOT_REACHABLE, NOT_CONNECTED or a plain cause) */
  away(machine: string, said: AcrossFact): string
  /** The task mail to the child did not go */
  taskRefused(said: AcrossFact): string
}

/**
 * What a child on a linked machine reaches of the session manager (#1038), typed as the manager declares each member.
 * The manager builds it with getters for its fields (`SessionManager.parts`), so each is read when used, never kept.
 */
export type RemoteAgentsHost = Pick<
  DelegationHost,
  'hostCards' | 'autoBoundaryOpen' | 'trustGate' | 'children' | 'closing' | 'emit' | 'linkedReader' | 'linkedTasks' | 'meta' | 'store' | 'notice' | 'tellStart' | 'uiPreferences' | 'ensureProjectAccess' | 'files' | 'adapters' | 'startTexts'
> & { readonly remoteTexts: RemoteStartTexts }

/** The start's own fields a start over the link reads */
type Start = Pick<StartOpts, 'task' | 'worktree' | 'tool' | 'difficulty' | 'name' | 'lsp'>

/**
 * A start on a linked machine (#1038) and the hub's record of what it started there. A start with `machine` makes the child in that
 * machine's checkout of the project named (or the caller's own): the same `origin` (`gitRemoteKey`), after a card that names the machine.
 * A start in a linked machine's project makes it there behind the pair card. Its task goes as mail across the link (#1948 step 6).
 * Whose a turn there is, is that machine's to say: nothing here reads the person's own turns on it (#1038, RV13).
 */
export class RemoteAgents {
  /** Whether a machine takes this hub's tasks (`LinkedMachineConnection.takesTasks`, #1948 step 6). Set by main.ts */
  machineTasks: ((machineId: string) => boolean | undefined) | null = null

  private loaded: StoredRemoteAgent[] | null = null

  constructor(private readonly host: RemoteAgentsHost) {}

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
    for (const [callerId, children] of lost) this.host.notice(callerId, this.texts.legacy(children))
    this.save(stored.map(({ owed: _o, whose: _w, given: _g, queued: _q, sent: _s, turn: _t, ...r }) => r))
  }

  /** The hub's record of a child on a linked machine, by its qualified id */
  of(sessionId: string): RemoteAgent | undefined {
    return this.records().find((r) => r.sessionId === sessionId)
  }

  /** A child started here on a linked machine, by its name and machine as one name (`MailSessionsHost.linkedChild`) */
  named(sessionId: string): { name: string } | undefined {
    const r = this.of(sessionId)
    return r && { name: oneLineText(`${r.name} on ${r.machine}`, 120) }
  }

  /**
   * A handoff gave the original's work to `to` (#693): its children on linked machines are the heir's. Returns them, whose tasks the handoff moves
   * with the original's mail (`Handoffs.handOver`, #1948 step 6)
   */
  moveCaller(from: string, to: string): string[] {
    const moving = this.records().filter((r) => r.callerId === from)
    if (!moving.length) return []
    this.save(this.records().map((r) => (r.callerId === from ? { ...r, callerId: to } : r)))
    for (const r of moving) this.owned(r.sessionId, to)
    return moving.map((r) => r.sessionId)
  }

  /** A start that goes to a linked machine: with `machine`, the checkout there of the project placed; else the linked project placed */
  async start(callerId: string, opts: Start & { machine?: string }, place: StartPlace): Promise<ChildRunResult> {
    const machine = opts.machine?.trim()
    if (machine) return this.startOn(callerId, { ...opts, machine }, place)
    // sessions-across.ts sends a start here only with a machine or a linked project
    return this.startInProject(callerId, opts, place.there!, place.consent)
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
    // The linked project named is on that machine: the start goes there as any start in its project
    if (place.there?.machineId === machine.id) return this.startInProject(callerId, opts, place.there, place.consent)
    const project = place.there ?? place.here
    if (!caller || !project) return { ok: false, error: this.texts.machineNeedsProject }
    // Trust and level of a project here, checked before anything is asked, as by a local start's first gate
    if (place.here) {
      const untrusted = this.host.trustGate(callerId, place.here.id, 'starting agents')
      if (untrusted) return { ok: false, error: untrusted }
      const refused = agentStartGateError(this.host, callerId, place.here.id)
      if (refused) return { ok: false, error: refused }
    }
    const origin = place.there ? await reader.origin(place.there) : { ok: true as const, origin: await this.host.files.projectOrigin(project.id) }
    if (!origin.ok) return { ok: false, error: this.texts.notStarted(place.there?.machine ?? machine.name, origin.said) }
    const found = await this.checkoutOn(machine, project, origin.origin, reader)
    if ('error' in found) return { ok: false, error: found.error }
    const target = found.project
    /*
     * An auto caller's child runs auto there too where that machine takes it (#1273), and then no card is raised. Only in
     * a project that machine trusts: a machine on an older build still starts sessions in an untrusted one, so there it is a
     * `normal` child behind the card, as a `normal` caller's
     */
    const asked = this.callerPreset(callerId) === 'auto' && target.trusted === true ? await this.autoThere(machine, reader) : null
    if (asked && 'error' in asked) return { ok: false, error: asked.error }
    // Its work goes as mail (#1948 step 6): a machine whose Centralu takes no tasks from this hub is told to update before anything is asked or made
    const takes = this.machineTasks?.(machine.id)
    if (!this.host.linkedTasks) return { ok: false, error: this.texts.noMail(machine.name) }
    if (takes === undefined) return { ok: false, error: this.texts.stillConnecting(machine.name) }
    if (takes !== true) return { ok: false, error: this.texts.olderThere(machine.name) }
    const tool = opts.tool ?? target.defaultTool ?? caller.tool
    // The person's model for a difficulty is read here, as for a local child; the machine is not asked for its list
    const label = this.host.adapters.get(tool)?.descriptor.label ?? tool
    const { model, effort, difficulty, fellBack } = agentChoice(opts, undefined, this.host.uiPreferences().agentModels?.[tool], label, this.texts.machinePicks(machine.name))
    const given = givenAgentName(opts.name)
    const siblings = [...this.records().filter((r) => r.callerId === callerId).map((r) => r.name), ...[...this.host.meta.values()].filter((s) => s.askedBy === callerId).map((s) => s.name)]
    const basis = given ?? distinguishingText(opts.task, siblings)
    const branch = opts.worktree ? agentBranch(basis, randomUUID()) : undefined
    const name = given ?? (branch ? undefined : agentName(basis))
    // Decided from the caller as it is now, after every wait above (#1273): one that left `auto` meanwhile gets its own preset's card and child
    const callerNow = this.callerPreset(callerId)
    const there = callerNow === 'auto' ? asked : null
    const preset: PermissionPreset = there?.auto ? 'auto' : remotePreset(callerNow)
    const detail: Extract<ApprovalDetail, { kind: 'agent_start' }> = {
      kind: 'agent_start',
      project: { id: target.id, name: target.name },
      tool,
      ...(model ? { model } : {}),
      ...(difficulty ? { difficulty } : {}),
      preset,
      ...(branch ? { worktree: { branch } } : {}),
      text: taskLine(opts.task),
      ...(given ? { name: given } : {}),
      machine: machine.name,
      ...(there && !there.auto ? { autoWithheld: there.withheld } : {}),
    }
    /*
     * Asked each time (#1038), with no "always": nothing is remembered for another machine. Except for an `auto` caller whose
     * child runs `auto` there too (owner decision 2026-10-19, #1273): that machine's own switch lets a linked computer's `auto` reach it
     */
    const unasked = there?.auto === true && this.host.autoBoundaryOpen(callerId, `start an agent on ${machine.name} under auto`)
    const decided = (async (): Promise<ChildRunResult> => {
      const decision = unasked ? 'allow' : await this.host.hostCards.askHost(callerId, detail, undefined, { alwaysAsk: true })
      if (decision === 'deny') return { ok: false, error: this.texts.denied(machine.name) }
      if (decision === null) return { ok: false, error: this.texts.withdrawn }
      // The caller's preset may have changed while the card stood: never a child above it (#1273)
      const now = this.callerPreset(callerId)
      if (!presetWithin(preset, now)) return { ok: false, error: this.texts.lowered(now, preset, machine.name) }
      return this.makeChild(callerId, opts, { machine, target, tool, ...(name ? { name } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(fellBack ? { fellBack } : {}), ...(branch ? { branch } : {}), preset, there, unasked }, reader)
    })()
    if (unasked) return decided
    // The card stands for the person: the call answers at once (design §3), and the caller hears how it ended by a notice (design §12)
    void decided.then((r) => this.tell(callerId, opts.task, r, { project: target.name, machine: machine.name, worktree: !!branch }))
    return { ok: true, state: 'pending', sessionId: '', sessionName: '', tool }
  }

  /** How a start that answered while its card stood ended, as Centralu's notice to the caller (W20, or why none started) */
  private tell(callerId: string, task: string, r: ChildRunResult, where: { project: string; machine: string; worktree: boolean }): void {
    this.host.tellStart(callerId, r.ok && r.state === 'working'
      ? { started: { session: { id: r.sessionId, name: r.sessionName }, taskMail: taskMailOf(r), ...(r.notice ? { note: r.notice } : {}), ...where } }
      : { notStarted: { task, why: r.ok ? '' : r.error } })
  }

  /**
   * A session started on a task in a project of a linked machine, made over the link: a child there is level 1 there (design §6). Behind the pair
   * card it answers at once (design §3), and the caller hears how it ended by a notice (design §12)
   */
  private startInProject(callerId: string, opts: Start, there: LinkedProject, consent: boolean): Promise<ChildRunResult> | ChildRunResult {
    // The difficulty's model the person chose in Settings, as for a child on this computer
    const tool = opts.tool ?? there.defaultTool ?? undefined
    const { model, effort } = opts.difficulty && tool ? agentChoice({ difficulty: opts.difficulty }, undefined, this.host.uiPreferences().agentModels?.[tool], tool) : {}
    const branch = opts.worktree ? agentBranch(givenAgentName(opts.name) ?? opts.task, randomUUID()) : undefined
    const make = () => this.makeInProject(callerId, opts.task, there, { ...(opts.tool ? { tool: opts.tool } : {}), ...(opts.name ? { name: opts.name } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(branch ? { branch } : {}) })
    if (!consent) return make()
    void this.host.ensureProjectAccess(callerId, there.id, 'delegate', { text: opts.task, machine: { name: there.machine, project: there.name } }).then(async (asked) => {
      const r = asked.ok ? await make() : { ok: false as const, error: asked.error }
      this.tell(callerId, opts.task, r, { project: there.name, machine: there.machine, worktree: !!branch })
    })
    return { ok: true, state: 'pending', sessionId: '', sessionName: '', tool: tool ?? '' }
  }

  /**
   * The session made in a linked machine's project, never above the caller's own preset and `normal` at most on the link: an `auto` one is
   * carried as the caller's, so it runs `auto` there only while that machine's own "Allow auto from a linked computer" switch is on
   * (#1273). Its task goes as mail across the link that needs its reply (design §6); one that fails answers its error as is (owner 12-05 Q2)
   */
  private async makeInProject(callerId: string, task: string, there: LinkedProject, o: { tool?: string; name?: string; model?: string; effort?: string; branch?: string }): Promise<ChildRunResult> {
    const reader = this.host.linkedReader
    if (!reader) return { ok: false, error: this.texts.noLinks }
    const preset = this.callerPreset(callerId)
    const r = await reader.createSession(there, {
      ...(o.tool ? { tool: o.tool } : {}), ...(o.name ? { name: o.name } : {}), preset: lowestPreset(preset, 'normal'), ...(preset === 'auto' ? { callerPreset: 'auto' as const } : {}),
      ...(o.model ? { model: o.model } : {}), ...(o.effort ? { effort: o.effort } : {}), ...(o.branch ? { worktreeBranch: o.branch } : {}),
    })
    if (!r.ok) return { ok: false, error: this.texts.notStarted(there.machine, r.said) }
    if (!this.host.linkedTasks) return { ok: false, error: this.texts.noMail(there.machine) }
    const sent = await this.host.linkedTasks.send(callerId, r.sessionId, task, { origin: 'create_session' })
    if (!sent.ok) return { ok: false, error: this.texts.taskRefused(sent.said) }
    return { ok: true, state: 'working', sessionId: r.sessionId, sessionName: r.name, tool: o.tool ?? '', taskMail: sent.messageId, ...(r.worktreeBase ? { notice: r.worktreeBase } : {}) }
  }

  /** The child made on the machine once allowed, and its task sent as mail (`startOn`) */
  private async makeChild(
    callerId: string,
    opts: Start,
    c: {
      machine: { id: string; name: string }; target: LinkedProject; tool: string; name?: string; model?: string; effort?: string; branch?: string
      /** A difficulty named with no model set for it on this tool (`agentChoice`, #2350) */
      fellBack?: string
      /** The preset it is to run under there, what the machine said of an `auto` caller's, and whether no card was asked (#1273) */
      preset: PermissionPreset; there: AutoThere | null; unasked: boolean
    },
    reader: LinkedSessions,
  ): Promise<ChildRunResult> {
    const { machine, target, tool, name, model, effort, fellBack, branch, there, unasked } = c
    const made = await reader.createSession(target, {
      tool: tool,
      ...(name ? { name } : {}),
      // `normal` at most, which a machine from before #1273 keeps; the preset carried says `auto` only where it is taken
      preset: remotePreset(c.preset),
      callerPreset: carriedPreset(c.preset),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(branch ? { worktreeBranch: branch } : {}),
    })
    if (!made.ok) return { ok: false, error: this.texts.notMade(tool, machine.name, made.said) }
    /*
     * Started without a card on the machine's word that it takes `auto` (#1273), and it did not: its switch went off
     * since. A `normal` child there is what the card is for, so the one made is archived unstarted (no task was sent)
     */
    const childPreset: PermissionPreset = made.preset ?? remotePreset(c.preset)
    // Read again now: the caller's preset may have dropped while the machine made it (#1273)
    const now = this.callerPreset(callerId)
    const above = !presetWithin(childPreset, now)
    if (above || (unasked && childPreset !== 'auto')) {
      const gone = await reader.deleteSession(made.sessionId)
      return { ok: false, error: this.texts.madeAbove({ machine: machine.name, name: made.name, ...(above ? { now } : {}), preset: childPreset, ...(gone.ok ? {} : { kept: 'said' in gone ? gone.said : { fact: 'refused', computer: machine.name, why: 'starred' } }) }) }
    }
    const rec: RemoteAgent = {
      sessionId: made.sessionId, callerId, machineId: machine.id, machine: machine.name, name: made.name, tool,
      project: target.name, ...(branch ? { worktree: branch } : {}), startedAt: Date.now(), preset: childPreset,
    }
    this.save([...this.records(), rec])
    // Its row came to the windows before the hub knew whose it is: now it names the caller as its `askedBy`, and the caller points to it (#1038, #1416)
    this.owned(rec.sessionId, callerId)
    const tasks = this.host.linkedTasks
    if (!tasks) return { ok: false, error: this.texts.noMail(machine.name) }
    const sent = await tasks.send(callerId, rec.sessionId, opts.task, { origin: 'start_agent' })
    // Its error as it is: the session stays, the caller's child (owner 12-05 Q2)
    if (!sent.ok) return { ok: false, error: this.texts.taskRefused(sent.said) }
    const notes = [
      fellBack ?? '',
      // Where its worktree forked from, as the machine said (#1488)
      made.worktreeBase ?? '',
      model || effort ? this.texts.modelUnchecked(machine.name, model, effort) : '',
      opts.lsp ? this.texts.lspNotPassed(machine.name) : '',
      // As the machine started it: a switch turned off after its answer leaves a carded start under normal (#1273)
      there ? this.texts.autoNote(machine.name, there.auto && childPreset !== 'auto' ? { auto: false, withheld: 'machine_off' } : there) : '',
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
    this.loaded ??= readJsonObjects<StoredRemoteAgent>(
      this.host.store.settings.appSetting(REMOTE_AGENTS_KEY),
      (x) => typeof x.sessionId === 'string' && typeof x.callerId === 'string' && typeof x.machineId === 'string',
    )
    return this.loaded
  }

  private save(list: StoredRemoteAgent[]): void {
    this.loaded = list
    this.host.store.settings.setAppSetting(REMOTE_AGENTS_KEY, JSON.stringify(list))
  }

  /**
   * The child is gone from the machine: its record goes. A machine removed from Centralu sends nothing back any more, so the tasks still open to the
   * child are released here, and the stop notice tells their senders (mailbox.md §10.6.1); one deleted there is released there, and that crosses back
   * by the receipts
   */
  private forget(sessionId: string): void {
    const rec = this.of(sessionId)
    if (!rec) return
    this.save(this.records().filter((r) => r.sessionId !== sessionId))
    const reader = this.host.linkedReader
    if (reader && !reader.machineLinked(rec.machineId)) this.host.linkedTasks?.gone(sessionId)
  }

  /** The caller's preset as it is now; `safe` for one gone, so nothing is decided on a preset no one has */
  private callerPreset(callerId: string): PermissionPreset {
    return this.host.meta.get(callerId)?.permissionPreset ?? 'safe'
  }

  /** What the machine says of an `auto` caller's child (#1273): whether it takes `auto` from this computer, or why not */
  private async autoThere(machine: { id: string; name: string }, reader: LinkedSessions): Promise<AutoThere | { error: string }> {
    const r = await reader.hubAuto(machine.id)
    if (r.ok) return r.allowed ? { auto: true } : { auto: false, withheld: 'machine_off' }
    return { error: this.texts.autoUnknown(machine.name, r.said) }
  }

  /** The machine's project that is a checkout of the project's repository (`origin`): the same `origin`, read on both sides */
  private async checkoutOn(
    machine: { id: string; name: string },
    project: { name: string },
    origin: string | null,
    reader: LinkedSessions,
  ): Promise<{ project: LinkedProject } | { error: string }> {
    const key = origin ? gitRemoteKey(origin) : null
    if (!origin || !key) return { error: this.texts.noOrigin(machine.name, !!origin) }
    // Only this machine is waited for if it is down (#1532): a lookup does not wait on the others
    const all = await reader.projects({ machineId: machine.id })
    const away = all.away.find((a) => a.machineId === machine.id)
    if (away) return { error: this.texts.away(machine.name, away.said) }
    const theirs = all.projects.filter((p) => p.machineId === machine.id)
    const read = await Promise.all(theirs.map(async (p) => ({ p, r: await reader.origin(p) })))
    // Asked and not reached: the link went away after the list was read. That is the machine away, not a machine without the checkout
    const unreached = read.map(({ r }) => (!r.ok && r.said.fact === 'away' ? r.said : null))
    if (read.length > 0 && unreached.every((e) => e !== null)) {
      return { error: this.texts.away(machine.name, { fact: 'away', computer: machine.name, ...(unreached.every((e) => e?.fact === 'away' && e.waitsForPerson) ? { waitsForPerson: true as const } : {}) }) }
    }
    const same = read.filter(({ r }) => r.ok && r.origin && gitRemoteKey(r.origin) === key).map(({ p }) => p)
    const chosen = same.length === 1 ? same[0] : same.filter((p) => p.name === project.name).length === 1 ? same.find((p) => p.name === project.name) : undefined
    if (chosen) return { project: chosen }
    if (same.length) return { error: this.texts.severalCheckouts(machine.name, key, same.map((p) => p.name)) }
    return { error: this.texts.noCheckout(machine.name, key, read.map(({ p, r }) => ({ name: p.name, origin: r.ok ? r.origin : undefined }))) }
  }
}
