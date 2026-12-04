import { randomUUID } from 'node:crypto'
import { gitRemoteKey, type ApprovalDetail, type PermissionPreset, type SessionInfo, type SessionState, isAssistantKind, oneLineText } from '@cc/protocol'
import type { AgentSessionOpts, ChildRunResult, LinkedProject, LinkedSessions, OrchestratedSession, StartAgentOpts } from '../adapters/contract.js'
import { NOT_CONNECTED, NOT_CONNECTED_PHRASE, NOT_REACHABLE } from '../adapters/contract.js'
import { awayRefusal } from '../links/machine-reach.js'
import { gitValidBranchName } from '../dev-services/git-worktree.js'
import { readJsonObjects } from '../dev-services/store/json.js'
import { heldLine } from '../mail/across-core.js'
import { inTurn } from '../idle.js'
import { agentStartGateError } from './agent-start-gates.js'
import { ANSWER_READ_MAX_CHARS, clipAnswer, NO_WORDS, taskLine } from './ask-project.js'
import type { DelegationHost } from './delegation-host.js'
import type { LinkedEvent } from './linked-reports.js'
import { agentBranch, agentChoice, agentName, distinguishingText, givenAgentName, presetWithin, remoteAgentFrame } from './start-agent.js'
import { autoNotice, bare, carriedPreset, remotePreset, remoteWorktreeLine, shownRemote, type AutoThere } from './remote-agent-words.js'
import { ASK_THE_PERSON } from './start-agent-terms.js'
import { notStartedLine, startedLine } from '../start-texts.js'
import { labelOf } from './transcript-view.js'
import { raceTimeout } from '../timing.js'
import { call, FILL } from '../call-shape.js'
import { shortId } from '../session-ref.js'

/**
 * A child start_agent started on a linked machine (#1038), as the hub keeps it: the machine's session (its qualified
 * id), the session that started it, and what the hub says of it when the machine cannot be asked. Kept in the store, so
 * agent_session still finds it after the hub restarts. The work given it is the mailbox's, tasks across the link (#1948 step 6)
 */
/** What a machine's session's cards are read and answered as: one of the caller's children there, or a session it gave an ask_project task */
type CardHolder = Pick<RemoteAgent, 'sessionId' | 'callerId' | 'name' | 'machine' | 'tool'>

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
  /**
   * The preset the machine started it under (#1273): a send is refused once the caller has less, as a local
   * child's is (`agent-session-actions.ts`). Absent from a record made before #1273, when it was `normal` at most
   */
  preset?: PermissionPreset
  startedAt: number
}

/**
 * A record as a build before #1948 step 6 kept it: what the hub owed the caller of the child's turn (`owed`), and its own reading of whose each
 * turn there was. Read once at startup (`restore`), and dropped
 */
type StoredRemoteAgent = RemoteAgent & { owed?: unknown; whose?: unknown; given?: unknown; queued?: unknown; sent?: unknown; turn?: unknown }
const LEGACY = ['owed', 'whose', 'given', 'queued', 'sent', 'turn'] as const

/**
 * How long a start waits for the machine to say its instructions for agents now (#1161), once the child is made
 * there: the machine just answered, so this is short. Past it, what it listed before the card goes with the task
 */
const INSTRUCTIONS_WAIT_MS = 5_000

/** Where the hub keeps its children on linked machines: one app setting, so an older build leaves it alone */
export const REMOTE_AGENTS_KEY = 'remote_agents'

/** An at-rest child's answer when no report on a task of the caller's came back: nothing of a turn that was not the caller's is read (#1038) */

/** What a start on a machine that takes no work from this hub says to do (#1948 step 6) */
const stillConnecting = (machine: string) => `${machine} is still connecting to this computer, so nothing was made there. Try again in a moment.`
const olderThere = (machine: string) => `${machine} runs an older Centralu, which takes no work from this computer. Update Centralu on ${machine}, or start the session here.`
/** What a child on a machine says when this computer's own mail, which carries its work, is not running */
const NO_MAIL = 'this computer gives work to another machine only by mail, and its mail is not running'
/** The refusal to stop or archive a session the caller did not start, here or on a machine */
export const notStartedHere = (id: string): string => `${id} is not a session this session started: you can stop or archive only sessions you started.`
/** The same, as the answer to a send to another machine (ask_project, the Assistant's tasks) */
export const NOTHING_SENT_NO_MAIL = `Nothing was sent: ${NO_MAIL}.`

/**
 * What a child on a linked machine reaches of the session manager (#1038), typed as the manager declares each member.
 * The manager builds it with getters for its fields (`SessionManager.parts`), so each is read when used, never kept.
 */
export type RemoteAgentsHost = Pick<
  DelegationHost,
  'hostCards' | 'autoBoundaryOpen' | 'trustGate' | 'children' | 'closing' | 'emit' | 'linkedReader' | 'linkedTasks' | 'meta' | 'store' | 'notice' | 'uiPreferences' | 'files' | 'linkedReports' | 'adapters'
>

/**
 * The project's ceiling on agents working at once (`AgentStartGates`, reached through the start flow): a child on a
 * linked machine counts under its parent's project (#1038), and its start holds a place from its check, as a local one
 */
export type AgentPlaces = {
  agentCeilingError(callerId: string, projectId: string): string | null
  reservePlace(callerId: string, projectId: string): { release: () => void } | { error: string }
}

/**
 * start_agent on a linked machine (#1038) and agent_session on what it starts there. The child is a session of the
 * machine's checkout of the caller's repository (the same `origin`, `gitRemoteKey`), made over the link under the
 * caller's preset and one level below it in the agent depth (`CreateSessionParams.agentDepth`), after a card that
 * names the machine. Its work goes as mail (#1948 step 6, docs/plans/mailbox.md §10.6): the start's task is a task
 * across the link, which that machine's delivery gives the child (held while it is busy) and its engine reports; the
 * report comes back answering the task here, as a local child's does, and a call that waits reads it. Whose a turn there
 * is, is that machine's to say: nothing here reads the person's own turns on it (#1038, RV13).
 */
export class RemoteAgents {
  /** Whether a machine takes this hub's tasks (`LinkedMachineConnection.takesTasks`, #1948 step 6). Set by main.ts */
  machineTasks: ((machineId: string) => boolean | undefined) | null = null

  private loaded: StoredRemoteAgent[] | null = null

  constructor(
    private readonly host: RemoteAgentsHost,
    private readonly places: AgentPlaces,
  ) {}

  /**
   * At startup: a record a build before #1948 step 6 kept owed its caller the end of the child's turn by the relayed report, which is gone. Its
   * caller is told once, in one notice for all its children, where to read it, and the old fields are dropped, so no later start tells it again
   */
  restore(): void {
    const stored = this.records()
    if (!stored.some((r) => LEGACY.some((k) => k in r))) return
    const notices = new Map<string, string[]>()
    for (const r of stored) {
      // What the old build held for the child while it was busy is not sent by this one: said, never dropped without a word
      const held = Array.isArray(r.queued) ? r.queued.length : 0
      if ((r.owed === undefined && !held) || !this.host.meta.has(r.callerId)) continue
      const text = [
        r.owed === undefined ? '' : `Centralu was updated while "${r.name}" on ${r.machine} was working on a task from this session, so its report will not arrive. ${call('sessions', 'read', { sessionId: shortId(r.sessionId) })} shows where it stands.`,
        held ? `Centralu was updated while ${held === 1 ? 'a message' : `${held} messages`} from this session waited for "${r.name}" on ${r.machine} to be free. ${held === 1 ? 'It was' : 'They were'} not sent; send again what still matters.` : '',
      ].filter(Boolean)
      notices.set(r.callerId, [...(notices.get(r.callerId) ?? []), ...text])
    }
    for (const [callerId, lines] of notices) this.host.notice(callerId, lines.join('\n'))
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
   * How many children the project's sessions started on linked machines are working now (#1038): a task their caller gave is open (not reported,
   * withdrawn or released). A removed machine's child is out of reach for good, and holds no place (#1038)
   */
  workingIn(projectId: string): number {
    const mine = this.records().filter((r) => this.host.meta.get(r.callerId)?.projectId === projectId)
    if (!mine.length) return 0
    const reader = this.host.linkedReader
    return mine.filter((r) => reader?.machineLinked(r.machineId) === true && this.openTask(r) !== undefined).length
  }

  /**
   * The caller is gone (trashed): its children's records go (#1038). Each stays on its machine, and goes back to that machine's project in
   * the sidebar
   */
  forgetCaller(callerId: string): void {
    for (const r of this.records().filter((x) => x.callerId === callerId)) {
      this.forget(r.sessionId, false)
      this.owned(r.sessionId, null)
    }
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

  async startAgent(callerId: string, opts: StartAgentOpts & { machine: string }): Promise<ChildRunResult> {
    const caller = this.host.meta.get(callerId)
    if (!caller?.projectId) {
      return { ok: false, error: isAssistantKind(caller?.kind)
        ? `The Assistant starts a session on a linked machine in a project there: ${call('sessions', 'start', { project: FILL, task: FILL })}. machine is for a project's session.`
        : 'This session belongs to no project, so it cannot start agents.' }
    }
    // Said, and an `auto` caller's crossing logged, before anything is asked, as by a local start's first gate
    const project = this.host.store.projects.listProjects().find((p) => p.id === caller.projectId)
    if (!project) return { ok: false, error: 'This session\'s project is no longer registered.' }
    const untrusted = this.host.trustGate(callerId, project.id, 'starting agents')
    if (untrusted) return { ok: false, error: untrusted }
    const refused = this.gateError(callerId)
    if (refused) return { ok: false, error: refused }
    // Counted under the caller's project, as a local child is (#1038); checked before anything is asked
    const full = this.places.agentCeilingError(callerId, project.id)
    if (full) return { ok: false, error: full }
    const reader = this.host.linkedReader
    if (!reader) return { ok: false, error: 'No machine is linked to this computer, so no session can be started on one. Start it here, without machine.' }
    const machine = reader.machineNamed(opts.machine)
    if (!machine) return { ok: false, error: `No linked machine is called "${opts.machine}". ${call('sessions', 'find')} lists the linked machines' sessions, each with its machine.` }
    const found = await this.checkoutOn(machine, project, reader)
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
    if (!this.host.linkedTasks) return { ok: false, error: `Nothing was made on ${machine.name}: ${NO_MAIL}.` }
    if (takes === undefined) return { ok: false, error: stillConnecting(machine.name) }
    if (takes !== true) return { ok: false, error: olderThere(machine.name) }
    const tool = opts.tool ?? target.defaultTool ?? caller.tool
    // The person's model for a difficulty is read here, as for a local child; the machine is not asked for its list
    const label = this.host.adapters.get(tool)?.descriptor.label ?? tool
    // The machine may apply its own remembered model for the project: this computer cannot name it
    const { model, effort, difficulty, fellBack } = agentChoice(opts, undefined, this.host.uiPreferences().agentModels?.[tool], label, `the model ${machine.name} picks for it`)
    const given = givenAgentName(opts.name)
    const siblings = [...this.records().filter((r) => r.callerId === callerId).map((r) => r.name), ...[...this.host.meta.values()].filter((s) => s.askedBy === callerId).map((s) => s.name)]
    const basis = given ?? distinguishingText(opts.task, siblings)
    let branch: string | undefined
    if (opts.worktree || opts.branch) {
      const asked = opts.branch?.trim()
      if (asked && !(await gitValidBranchName(asked))) return { ok: false, error: `Not a valid branch name: ${asked}` }
      branch = asked || agentBranch(basis, randomUUID())
    }
    const name = given ?? (branch ? undefined : agentName(basis))
    /*
     * Decided from the caller as it is now, after every wait above (#1273): a caller that left `auto` while the
     * machine was asked gets its own preset's card and child, never the `auto` it no longer has
     */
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
     * Asked each time (#1038), with no "always": nothing is remembered for another machine. Except for an `auto`
     * caller whose child runs `auto` there too (owner decision 2026-10-19, #1273): the person let this session act
     * without asking, and that machine's own switch lets a linked computer's `auto` reach it. A `normal` or `safe`
     * caller, or a machine whose switch is off or that cannot take `auto`, is asked
     */
    const unasked = there?.auto === true && this.host.autoBoundaryOpen(callerId, `start an agent on ${machine.name} under auto`)
    const decided = (async (): Promise<ChildRunResult> => {
      const decision = unasked ? 'allow' : await this.host.hostCards.askHost(callerId, detail, undefined, { alwaysAsk: true })
      // The card may have stood a while: what the start rests on in the caller is read again, and its reason comes first
      const after = this.gateError(callerId)
      if (after) return { ok: false, error: after }
      if (decision === 'deny') return { ok: false, error: `The person did not allow this session to start an agent on ${machine.name}. Do not start one again unless they tell you to. ${ASK_THE_PERSON}` }
      if (decision === null) return { ok: false, error: `No session was created: the question to the person was withdrawn. ${ASK_THE_PERSON}` }
      // The caller's preset may have changed while the card stood: never a child above it (#1273)
      const lowered = this.loweredError(callerId, preset, `so nothing was started on ${machine.name}`)
      if (lowered) return { ok: false, error: lowered }
      // A place is held from here until the child counts (its task open), so starts at once cannot pass the ceiling together
      const place = this.places.reservePlace(callerId, project.id)
      if ('error' in place) return { ok: false, error: place.error }
      try {
        return await this.makeChild(callerId, caller, opts, { machine, target, tool, name, model, effort, fellBack, branch, preset, there, unasked }, reader, place.release)
      } finally {
        place.release()
      }
    })()
    if (unasked) return decided
    // The card stands for the person: the call answers at once (design §3), and the caller hears how it ended by a notice (design §12)
    void decided.then((r) => {
      this.host.notice(callerId, r.ok && r.state === 'working'
        ? startedLine({ session: { id: r.sessionId, name: r.sessionName }, ...(r.taskMail ? { taskMail: r.taskMail } : {}), project: target.name, machine: machine.name, worktree: !!branch })
        : notStartedLine(opts.task, r.ok ? 'No session was created.' : r.error))
    })
    return { ok: true, state: 'pending', sessionId: '', sessionName: '', tool }
  }


  /** The child made on the machine once allowed, its task sent as mail, and its report waited for (`startAgent`) */
  private async makeChild(
    callerId: string,
    caller: SessionInfo,
    opts: StartAgentOpts & { machine: string },
    c: {
      machine: { id: string; name: string }; target: LinkedProject; tool: string; name?: string; model?: string; effort?: string; branch?: string
      /** A difficulty named with no model set for it on this tool (`agentChoice`, #2350) */
      fellBack?: string
      /** The preset it is to run under there, what the machine said of an `auto` caller's, and whether no card was asked (#1273) */
      preset: PermissionPreset; there: AutoThere | null; unasked: boolean
    },
    reader: LinkedSessions,
    counted: () => void,
  ): Promise<ChildRunResult> {
    const { machine, target, tool, name, model, effort, fellBack, branch, there, unasked } = c
    const made = await reader.createSession(target, {
      tool: tool as never,
      ...(name ? { name } : {}),
      // `normal` at most, which a machine from before #1273 keeps; the preset carried says `auto` only where it is taken
      preset: remotePreset(c.preset),
      callerPreset: carriedPreset(c.preset),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(branch ? { worktreeBranch: branch } : {}),
    })
    if (!made.ok) return { ok: false, error: `Could not start ${tool} on ${machine.name}: ${bare(made.error)}. ${ASK_THE_PERSON}` }
    /*
     * Started without a card on the machine's word that it takes `auto` (#1273), and it did not: its switch went off
     * since. A `normal` child there is what the card is for, so the one made is deleted unstarted (no task was sent)
     */
    const childPreset: PermissionPreset = made.preset ?? remotePreset(c.preset)
    // Read again now: the caller's preset may have dropped while the machine made it (#1273)
    const above = !presetWithin(childPreset, this.callerPreset(callerId))
    if (above || (unasked && childPreset !== 'auto')) {
      const why = above
        ? `this session now runs under ${this.callerPreset(callerId)}, below the ${childPreset} the session made there runs under`
        : `${machine.name} no longer takes auto from this computer (its "Allow auto from a linked computer" setting was turned off)`
      const gone = await reader.deleteSession(made.sessionId)
      return {
        ok: false,
        error: `${why}, so the session made there was given no task and went to ${machine.name}'s session archive${gone.ok ? '' : `, or would have: it could not be deleted (${bare(gone.error)}), so "${made.name}" stays there with no task`}. Start it again to ask the person. ${ASK_THE_PERSON}`,
      }
    }
    const label = labelOf(this.host.store.messages, caller)
    /*
     * The instructions of the machine's own copy of the project (#1161 item 2): its paths and its shell. Read again now
     * (#1161): the card may have stood a while, and a machine connected on demand was listed from its mirror
     */
    const task = remoteAgentFrame(label, opts.task, await this.instructionsOn(reader, target))
    const rec: RemoteAgent = {
      sessionId: made.sessionId, callerId, machineId: machine.id, machine: machine.name, name: made.name, tool,
      project: target.name, ...(branch ? { worktree: branch } : {}), startedAt: Date.now(), preset: childPreset,
    }
    this.save([...this.records(), rec])
    // Its row came to the windows before the hub knew whose it is: now it names the caller as its `askedBy`, and the caller points to it (#1038, #1416)
    this.owned(rec.sessionId, callerId)
    const sent = await this.giveTask(rec, callerId, task)
    if (!sent.ok) return { ok: false, error: `The session "${rec.name}" [${rec.sessionId}] was made on ${machine.name} but did not take the task: ${bare(sent.text)}. Send it again by mail, or archive it with ${call('sessions', 'archive', { sessionId: shortId(rec.sessionId) })}.` }
    // It counts by itself now: its task is open (`workingIn`)
    counted()
    const unchecked = [
      // The link dropped since the session was made: the task waits here for it
      sent.held ? heldLine(machine.name) : '',
      fellBack ?? '',
      // Where its worktree forked from, as the machine said (#1488); a machine from before it says nothing
      made.worktreeBase ?? '',
      model || effort ? `${[model && `model "${model}"`, effort && `effort "${effort}"`].filter(Boolean).join(' and ')} not checked against ${machine.name}'s list` : '',
      // Not passed across (#1038): said, rather than dropped without a word
      opts.lsp ? `lsp is not passed to another machine: it starts as ${machine.name} starts a session` : '',
      // As the machine started it: a switch turned off after its answer leaves a carded start under normal (#1273)
      there ? autoNotice(machine.name, there.auto && childPreset !== 'auto' ? { auto: false, withheld: 'machine_off' } : there) : '',
    ].filter(Boolean).join('; ') || undefined
    const result: ChildRunResult = { ...this.working(rec, true), taskMail: sent.messageId }
    return result.ok && unchecked ? { ...result, notice: [result.notice, unchecked].filter(Boolean).join('; ') } : result
  }

  /** The start task for the child, as a task from the caller across the link (#1948 step 6): the machine holds it while the child is busy, and reports it */
  private giveTask(rec: RemoteAgent, callerId: string, text: string): Promise<{ ok: true; messageId: string; held?: true } | { ok: false; text: string }> {
    const tasks = this.host.linkedTasks
    return tasks ? tasks.send(callerId, rec.sessionId, text, { origin: 'start_agent' }) : Promise.resolve({ ok: false, text: NO_MAIL })
  }

  /**
   * The instructions of the machine's copy of the project as it has them now (#1161 item 2), or as it listed them
   * before the card when it cannot say (#1161): a reader without the read, one that fails or throws, one that
   * does not answer within `INSTRUCTIONS_WAIT_MS`. Never a reason the start stops; a machine that predates them listed
   * none, so its child starts without them, as it did before.
   */
  private async instructionsOn(reader: LinkedSessions, target: LinkedProject): Promise<string> {
    const listed = target.agentInstructions ?? ''
    if (typeof reader.agentInstructions !== 'function') return listed
    const now = await raceTimeout(reader.agentInstructions(target).catch(() => null), INSTRUCTIONS_WAIT_MS, null)
    return now?.ok ? now.text : listed
  }

  /** A stop or an archive of a child on a linked machine (#1038), through the link */
  agentSession(callerId: string, rec: RemoteAgent, opts: AgentSessionOpts): Promise<ChildRunResult> {
    return this.act(callerId, rec, opts)
  }

  private async act(callerId: string, rec: RemoteAgent, opts: AgentSessionOpts): Promise<ChildRunResult> {
    if (rec.callerId !== callerId) return { ok: false, error: notStartedHere(rec.sessionId) }
    const reader = this.host.linkedReader
    if (!reader) return { ok: false, error: `${rec.sessionId} is on ${rec.machine}, and no machine is linked to this computer now.` }
    const stateOf = async (): Promise<{ ok: true; state: SessionState } | { ok: false; error: string }> => {
      const r = await reader.read(rec.sessionId, 1)
      if (!r.ok) return { ok: false, error: `${rec.machine} cannot be asked about "${rec.name}" now: ${r.error ?? 'no answer'}` }
      return { ok: true, state: (r.state ?? 'idle') as SessionState }
    }
    switch (opts.action) {
      case 'stop': {
        const r = await this.stopThere(rec, callerId, reader)
        if (!r.ok) return { ok: false, error: `Could not stop "${rec.name}" on ${rec.machine}: ${bare(r.error)}.` }
        return { ok: true, state: 'stopped', sessionId: rec.sessionId, sessionName: rec.name, tool: rec.tool }
      }
      case 'delete': {
        // Gone already (#1038): deleted there, or its machine removed, while the hub could not see it
        const listed = await reader.list().catch(() => null)
        if (listed && this.gone(rec, reader, listed)) {
          this.forget(rec.sessionId)
          return {
            ok: true, state: 'deleted', sessionId: rec.sessionId, sessionName: rec.name, tool: rec.tool,
            notice: reader.machineLinked(rec.machineId) ? `It was no longer on ${rec.machine}; nothing was left to delete.` : `${rec.machine} was removed from Centralu; the session is forgotten here.`,
          }
        }
        const now = await stateOf()
        if (!now.ok) return now
        if (inTurn(now.state)) {
          const stopped = await this.stopThere(rec, callerId, reader)
          if (!stopped.ok) return { ok: false, error: `Could not stop "${rec.name}" on ${rec.machine} before deleting it: ${bare(stopped.error)}.` }
        } else this.host.linkedTasks?.withdraw(callerId, rec.sessionId)
        /*
         * The worktree made for it there goes with it when nothing would be lost (#1161 item 3): the machine decides, as
         * only it can read that worktree, and says what it left and why. Only one made for it: the record names the
         * branch this hub asked for, and a child started without a worktree is deleted as before
         */
        // A reader without the call (a stand-in) deletes as before
        const canClean = typeof reader.deleteAgentChild === 'function'
        const withWorktree = rec.worktree && canClean
          ? await reader.deleteAgentChild!(rec.sessionId, rec.worktree).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }))
          : undefined
        if (withWorktree && !withWorktree.ok) return { ok: false, error: `Could not delete "${rec.name}" on ${rec.machine}: ${bare(withWorktree.error)}.` }
        if (!withWorktree) {
          const r = await reader.deleteSession(rec.sessionId)
          if (!r.ok) return { ok: false, error: `Could not delete "${rec.name}" on ${rec.machine}: ${bare(r.error)}.` }
        }
        this.forget(rec.sessionId)
        return {
          ok: true, state: 'deleted', sessionId: rec.sessionId, sessionName: rec.name, tool: rec.tool,
          notice: `It went to ${rec.machine}'s session archive${remoteWorktreeLine(rec, withWorktree)}.`,
        }
      }
    }
  }

  /**
   * Stops the child's turn there, for a stop or a deletion by its caller (#1038): the caller's open tasks to it are withdrawn first (the withdrawal
   * crosses by the receipts), so the stopped turn reports nothing to it
   */
  private stopThere(rec: RemoteAgent, callerId: string, reader: LinkedSessions): ReturnType<LinkedSessions['interrupt']> {
    this.host.linkedTasks?.withdraw(callerId, rec.sessionId)
    return reader.interrupt(rec.sessionId)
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

  // ── What the caller gets ────────────────────────────────────────────────────────────────

  /** The caller's newest task to the child that is not settled: the work it is on for the caller (`LinkedTasks.open`) */
  private openTask(rec: RemoteAgent): string | undefined {
    return this.host.linkedTasks?.open(rec.callerId, rec.sessionId)
  }

  /**
   * Whether the child is no longer anywhere (#1038): its machine removed from Centralu, or the machine's sessions
   * (read now, or as last known when it cannot be asked) do not have it
   */
  private gone(rec: RemoteAgent, reader: LinkedSessions, listed: readonly OrchestratedSession[]): boolean {
    if (!reader.machineLinked(rec.machineId)) return true
    return !listed.some((s) => s.sessionId === rec.sessionId)
  }

  private working(rec: CardHolder, reported: boolean): Extract<ChildRunResult, { state: 'working' }> {
    return { ok: true, state: 'working', sessionId: rec.sessionId, sessionName: rec.name, tool: rec.tool, reported }
  }

  // ── The link ────────────────────────────────────────────────────────────────────────────

  /**
   * A machine's link is up again, or the machine was removed (the hub's resync of it): a child gone from it is forgotten (#1038), and holds
   * no place under the ceiling. Read as `list` reads it; not at all if it cannot be read
   */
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
   * on (`LinkDeps.ownerOf`), and this moves a row the windows hold already. The machine knows no parent for it, and
   * none for its folder: a session start_agent made there is never a worktree manager's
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
   * child are released `gone` here, and the stop notice tells their senders (mailbox.md §10.6.1); one deleted there is released there, and that
   * crosses back by the receipts. Not for a caller that is gone (`releases` false): its own going releases what it gave
   */
  private forget(sessionId: string, releases = true): void {
    const rec = this.of(sessionId)
    if (!rec) return
    this.save(this.records().filter((r) => r.sessionId !== sessionId))
    const reader = this.host.linkedReader
    if (releases && reader && !reader.machineLinked(rec.machineId)) this.host.linkedTasks?.gone(sessionId)
  }

  /** What start_agent rests on in the caller, read again after a card: a local start's (`agentStartGateError`) */
  private gateError(callerId: string): string | null {
    // Never the Assistant's place (`''`): a caller here is a project's session, and one with none has none registered
    return agentStartGateError(this.host, callerId, this.host.meta.get(callerId)?.projectId || null)
  }

  /** The caller's preset as it is now; `safe` for one gone, so nothing is decided on a preset no one has */
  private callerPreset(callerId: string): PermissionPreset {
    return this.host.meta.get(callerId)?.permissionPreset ?? 'safe'
  }

  /** Why a start stops when the caller's preset fell below the child's while it went on (#1273), or null */
  private loweredError(callerId: string, preset: PermissionPreset, what: string): string | null {
    const now = this.callerPreset(callerId)
    return presetWithin(preset, now) ? null : `This session now runs under ${now}, below the ${preset} the child would have run under, ${what}. Start it again if it is still wanted. ${ASK_THE_PERSON}`
  }

  /** What the machine says of an `auto` caller's child (#1273): whether it takes `auto` from this computer, or why not */
  private async autoThere(machine: { id: string; name: string }, reader: LinkedSessions): Promise<AutoThere | { error: string }> {
    const r = await reader.hubAuto(machine.id)
    if (r.ok) return r.allowed ? { auto: true } : { auto: false, withheld: 'machine_off' }
    return { error: `Could not tell whether ${machine.name} takes auto from this computer: ${bare(r.error)}. Nothing was started there.` }
  }

  /** The machine's project that is a checkout of this project's repository: the same `origin`, read on both sides */
  private async checkoutOn(
    machine: { id: string; name: string },
    project: { id: string; name: string },
    reader: LinkedSessions,
  ): Promise<{ project: LinkedProject } | { error: string }> {
    const origin = await this.host.files.projectOrigin(project.id)
    const key = origin ? gitRemoteKey(origin) : null
    if (!origin || !key) {
      return { error: `This project has ${origin ? 'a local folder as its origin remote' : 'no origin remote'}, so no checkout of it on ${machine.name} can be told apart. Start the agent here, without machine.` }
    }
    // Only this machine is waited for if it is down (#1532): a lookup does not wait on the others
    const all = await reader.projects({ machineId: machine.id })
    const away = all.away.find((a) => a.machineId === machine.id)
    // One the person disconnected names the person, who can connect it (#1341); `why` says what a call's attempt to connect it met (#1532)
    if (away) return { error: awayRefusal(machine.name, away.why, 'nothing was started there') }
    const theirs = all.projects.filter((p) => p.machineId === machine.id)
    const read = await Promise.all(theirs.map(async (p) => ({ p, r: await reader.origin(p) })))
    // Asked and not reached: the link went away after the list was read. That is the machine away, not a machine without the checkout
    const unreached = read.map(({ r }) => (!r.ok && (r.error.includes(NOT_REACHABLE) || r.error.includes(NOT_CONNECTED_PHRASE)) ? r.error : null))
    if (read.length > 0 && unreached.every((e) => e !== null)) {
      // One the person disconnected meanwhile says so, as above
      return { error: awayRefusal(machine.name, unreached.every((e) => e?.includes(NOT_CONNECTED_PHRASE)) ? NOT_CONNECTED : NOT_REACHABLE, 'nothing was started there') }
    }
    const same = read.filter(({ r }) => r.ok && r.origin && gitRemoteKey(r.origin) === key).map(({ p }) => p)
    const chosen = same.length === 1 ? same[0] : same.filter((p) => p.name === project.name).length === 1 ? same.find((p) => p.name === project.name) : undefined
    if (chosen) return { project: chosen }
    if (same.length) return { error: `${machine.name} has more than one checkout of ${key}: ${same.map((p) => `"${p.name}"`).join(', ')}, none named as this project is. Choosing among them is not available yet: the person can remove the extra one there.` }
    const listed = read.map(({ p, r }) => `"${p.name}" (${r.ok ? shownRemote(r.origin) : 'not read'})`).join(', ')
    return { error: `${machine.name} has no checkout of ${key}, so nothing was started there.${listed ? ` Its projects: ${listed}.` : ' It has no projects.'} The person can clone it there first.` }
  }
}

/**
 * A linked machine's session's answer to the task a call gave it, for start_agent's child and an ask_project task there alike: the words its report on
 * that task kept (`kept`), its turn's own (#1812). A session's latest turn there may be a later one (the person's, after the task's ended), so its last
 * words are read there only to give the whole answer, cut as an answer is cut here with the read that shows the rest (#1186), and only when they are the
 * report's: they begin with the words it kept. Otherwise, or when they cannot be read, the kept words are the answer. A report that kept none is a turn
 * that said nothing
 */
export async function linkedWords(reader: LinkedSessions | null, sessionId: string, name: string, kept: string | undefined): Promise<string> {
  if (!kept) return NO_WORDS
  const words = reader ? await reader.lastWords(sessionId, ANSWER_READ_MAX_CHARS, { turn: true }).catch(() => null) : null
  // The report keeps the head of the answer, cut with an ellipsis (`clipPreview`)
  const head = kept.endsWith('…') ? kept.slice(0, -1) : kept
  if (words?.ok && words.text.startsWith(head)) return clipAnswer(words.text, name, words.seq !== null ? { sessionId, seq: words.seq } : undefined)
  return kept === head ? clipAnswer(kept, name) : `${kept}[the rest is cut here; ${call('sessions', 'read', { sessionId: shortId(sessionId) })} reads it whole]`
}
