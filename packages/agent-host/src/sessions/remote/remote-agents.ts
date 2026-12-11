import { taskMailOf, type AutoThere, type RemoteStartTexts } from '../start-facts.js'
import { randomUUID } from 'node:crypto'
import { gitRemoteKey, presetWithin, readPreset, UNKNOWN_PRESET, type ApprovalDetail, type PresetAction, type PermissionPreset, oneLineText, displayName } from '@cc/protocol'
import type { LinkedProject, LinkedSessions } from '../../kernel/linked-sessions.js'
import type { OrchestratedSession } from '../../kernel/linked-sessions.js'
import { readJsonObjects } from '../../kernel/json.js'
import { agentStartGateError, type AgentStartGateHost } from '../agent-start-gates.js'
import type { SessionCore } from '../session-core.js'
import type { ChildRunResult, StartOpts, StartPlace } from '../ports.js'
import { agentBranch, agentChoice, agentName, distinguishingText, givenAgentName, sameByList } from '../start-agent.js'
import { START_AGENT_MODEL_CHECK_MS } from '../start-agent-terms.js'
import type { ToolQueries } from '../tool-queries.js'
import type { SessionsModules } from '../other-modules.js'

/** The task as one line on a card; past `max` characters it says how much there is in all (#838) */
function cardTask(task: string, max = 160): string {
  const flat = oneLineText(task)
  return flat.length > max ? `${flat.slice(0, max)}… (cut here; ${flat.length} characters in all)` : flat
}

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
  Pick<ToolQueries, 'modelsWithin'> & {
    /** The session's host cards (`HostCards.askHost`): the start's card raised */
    readonly hostCards: {
      askHost(sessionId: string, detail: Extract<ApprovalDetail, { kind: 'agent_start' }>, signal?: AbortSignal): Promise<'allow' | 'always' | 'deny' | null>
    }
    /** `HostCardsHost.presetAsks`: whether the session's preset raises a card for `action`; one let through is logged when `log` is given */
    presetAsks: (sessionId: string, action: PresetAction, risky: boolean, log?: string) => boolean
    readonly linkedReader: LinkedSessions | null
    readonly remoteTexts: RemoteStartTexts
  }

/** The start's own fields a start over the link reads */
type Start = Pick<StartOpts, 'task' | 'worktree' | 'tool' | 'model' | 'effort' | 'difficulty' | 'name' | 'lsp'>

/**
 * A start on a linked machine (#1038) and the hub's record of what it started there. A start with `machine` makes the child in that
 * machine's checkout of the project named (or the caller's own): the same `origin` (`gitRemoteKey`), after a card that names the machine.
 * A linked machine's project named is that checkout, for a caller that starts only in its own project when it has the same `origin` (owner
 * 12-05 B-21); the Assistant starts in it with no card. Its task goes as mail across the link that needs its reply (design §5).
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

  /** A start that goes to a linked machine: with `machine`, the checkout there of the project placed; else the linked project placed, on its machine */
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
    // The linked project named is on that machine: the child is made in it, with no checkout looked for
    const direct = place.there?.machineId === machine.id ? place.there : null
    const project = place.there ?? place.here
    if (!caller || !project) return { ok: false, error: this.texts.machineNeedsProject }
    // Trust of a project here, checked before anything is asked, as by a local start's first gate
    const gated = place.here && agentStartGateError(this.host, this.modules, callerId, place.here.id)
    if (gated) return { ok: false, error: gated }
    // The Assistant's start in a linked machine's project asks nothing and reads no origin; any other start is in the checkout of its project
    const unasked = !!direct && place.anywhere
    let target: LinkedProject
    if (direct && place.anywhere) target = direct
    else {
      const origin = place.there ? await reader.origin(place.there) : { ok: true as const, origin: await this.modules().projects.files.projectOrigin(project.id) }
      if (!origin.ok) return { ok: false, error: this.texts.notStarted(place.there?.machine ?? machine.name, origin.said) }
      // A linked project named by a caller that starts only in its own: it is its own when it has the same `origin`, as `checkoutOn` reads it
      if (place.there && !place.anywhere && !(await this.ownCheckout(place.here, origin.origin))) return { ok: false, error: this.host.startTexts.otherProject(place.there.name) }
      const found = direct ? { project: direct } : await this.checkoutOn(machine, project, origin.origin, reader)
      if ('error' in found) return { ok: false, error: found.error }
      target = found.project
    }
    // Where the caller's row turns on whether that machine takes auto (#1273), the machine is asked; its child then runs the caller's preset there with no card
    const asked = !unasked && this.machineMatters(callerId) ? await this.autoThere(machine, reader) : null
    if (asked && 'error' in asked) return { ok: false, error: asked.error }
    // Its work goes as mail (design §5): with no mailbox here, nothing is asked or made
    if (!this.modules().mail.view.linkedMail) return { ok: false, error: this.texts.noMail(machine.name) }
    const tool = opts.tool ?? target.defaultTool ?? caller.tool
    /*
     * The person's model for a difficulty is read here, as for a local child; the machine is not asked for its list. This
     * project's remembered choice gives only a named model's effort (#2265): with no model named, the machine picks. A
     * model named alone meets the person's choices by this host's list, the one Settings → Agents picked them from
     */
    const label = this.host.adapters.get(tool)?.descriptor.label ?? tool
    const remembered = opts.model && place.here ? this.host.store.projects.projectToolDefaults(place.here.id)[tool] : undefined
    const same = opts.model && !opts.effort ? sameByList((await this.host.modelsWithin(tool, START_AGENT_MODEL_CHECK_MS))?.models) : undefined
    const { model, effort, difficulty, fellBack } = agentChoice(
      opts, remembered, this.modules().preferences.store.uiPreferences().agentModels?.[tool], label, this.texts.machinePicks(machine.name), same,
    )
    const given = givenAgentName(opts.name)
    const siblings = [...this.records().filter((r) => r.callerId === callerId).map((r) => r.name), ...[...this.host.meta.values()].filter((s) => s.askedBy === callerId).map((s) => s.name)]
    const basis = given ?? distinguishingText(opts.task, siblings)
    const branch = opts.worktree ? agentBranch(basis, randomUUID()) : undefined
    const name = given ?? (branch ? undefined : agentName(basis))
    // Decided from the caller as it is now, after every wait above (#1273): one that left `auto` meanwhile gets its own preset's card and child
    const callerNow = this.callerPreset(callerId)
    const there = this.machineMatters(callerId) ? asked : null
    // The caller's own preset is what `makeChild` carries with no card, or where the machine takes it: never above the caller
    const preset: PermissionPreset = unasked || there?.auto ? callerNow : REMOTE_PRESET
    const detail: Extract<ApprovalDetail, { kind: 'agent_start' }> = {
      kind: 'agent_start',
      project: { id: target.id, name: target.name },
      tool,
      ...(model ? { model } : {}),
      ...(difficulty ? { difficulty } : {}),
      preset,
      ...(branch ? { worktree: { branch } } : {}),
      text: cardTask(opts.task),
      ...(given ? { name: given } : {}),
      machine: machine.name,
      ...(there && !there.auto ? { autoWithheld: there.withheld } : {}),
    }
    /*
     * Asked each time (#1038), with no "always": nothing is remembered for another machine. Unless the caller's preset lets
     * it through (`PRESET_ASKS.machineStart`): an `auto` caller whose child runs `auto` there too (owner decision 2026-10-19,
     * #1273), as that machine's own switch lets a linked computer's `auto` reach it
     */
    const byAuto = !this.host.presetAsks(callerId, 'machineStart', there?.auto !== true, `start an agent on ${machine.name} under auto`)
    const decided = (async (): Promise<ChildRunResult> => {
      const decision = unasked || byAuto ? 'allow' : await this.host.hostCards.askHost(callerId, detail)
      if (decision === 'deny') return { ok: false, error: this.texts.denied(machine.name) }
      if (decision === null) return { ok: false, error: this.texts.withdrawn }
      // The child runs at the preset the card showed, whatever the caller's became meanwhile (owner 12-05 B-8)
      return this.makeChild(callerId, opts, { machine, target, tool, ...(name ? { name } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(fellBack ? { fellBack } : {}), ...(branch ? { branch } : {}), preset, there, unasked: byAuto }, reader)
    })()
    if (unasked || byAuto) return decided
    // The card stands for the person: the call answers at once (design §3), and the caller hears how it ended by a notice (design §12)
    void decided.then((r) => this.tell(callerId, opts.task, r, { project: target.name, machine: machine.name, worktree: !!branch }))
    return { ok: true, state: 'pending', sessionId: '', sessionName: '', tool }
  }

  /** How a start that answered while its card stood ended, as Centralu's notice to the caller (W20, or why none started) */
  private tell(callerId: string, task: string, r: ChildRunResult, where: { project: string; machine: string; worktree: boolean }): void {
    this.modules().mail.view.notice(callerId, this.host.startTexts.told(r.ok && r.state === 'working'
      ? { started: { session: { id: r.sessionId, name: r.sessionName }, taskMail: taskMailOf(r), ...(r.notice ? { note: r.notice } : {}), ...where } }
      : { notStarted: { task, why: r.ok ? '' : r.error } }))
  }

  /** Whether `origin`, a linked project's, is the caller's own project's: the same repository (`gitRemoteKey`) */
  private async ownCheckout(own: { id: string } | null, origin: string | null): Promise<boolean> {
    const mine = own && (await this.modules().projects.files.projectOrigin(own.id))
    const key = mine ? gitRemoteKey(mine) : null
    return !!key && !!origin && gitRemoteKey(origin) === key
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
      // `ask`; the caller's preset carried says `auto` only where the machine takes it (`presetFromHub` there)
      preset: REMOTE_PRESET,
      callerPreset: c.preset,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(branch ? { worktreeBranch: branch } : {}),
    })
    if (!made.ok) return { ok: false, error: this.texts.notMade(tool, machine.name, made.said) }
    /*
     * Started with no card at the caller's preset, and the machine made it at another (its auto switch went off since,
     * #1273): that child is what a card is for, so it is archived unstarted (no task was sent). A caller whose own preset
     * fell below the child's while the machine made it is the same. A child a card allowed runs at what the card showed (owner 12-05 B-8)
     */
    const childPreset: PermissionPreset = made.preset ?? REMOTE_PRESET
    const now = this.callerPreset(callerId)
    const above = unasked && !presetWithin(childPreset, now)
    if (above || (unasked && childPreset !== c.preset)) {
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
    const mail = this.modules().mail.view.linkedMail
    if (!mail) return { ok: false, error: this.texts.noMail(machine.name) }
    const sent = await mail.send(callerId, rec.sessionId, opts.task)
    // Its error as it is: the session stays, the caller's child (owner 12-05 Q2)
    if (!sent.ok) return { ok: false, error: this.texts.taskRefused(sent.said) }
    const notes = [
      fellBack ?? '',
      // Where its worktree forked from, as the machine said (#1488)
      made.worktreeBase ?? '',
      model || effort ? this.texts.modelUnchecked(machine.name, model, effort) : '',
      opts.lsp ? this.texts.lspNotPassed(machine.name) : '',
      // As the machine started it: a switch turned off after its answer leaves a carded start under `ask` (#1273)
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

  /** Whether the caller's `PRESET_ASKS.machineStart` row turns on the machine taking auto (its `risky`) */
  private machineMatters(callerId: string): boolean {
    return this.host.presetAsks(callerId, 'machineStart', true) !== this.host.presetAsks(callerId, 'machineStart', false)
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
