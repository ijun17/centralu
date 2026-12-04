import { isAssistantKind, launchRefusal } from '@cc/protocol'
import { randomUUID } from 'node:crypto'
import type { Delegation } from './child-ownership.js'
import type { AgentStartRequest } from './agent-start-record.js'
import { taskLine } from './ask-project.js'
import { agentChoice, agentName, distinguishingText, givenAgentName, presetWithin } from './start-agent.js'
import { worktreeSetupFrame } from './worktree-sessions.js'
import { levelRefusal } from './levels.js'
import type {
  ApprovalDetail,
  PermissionPreset,
  SessionInfo,
} from '@cc/protocol'
import type { ChildRunResult, StartAgentOpts } from '../adapters/contract.js'
import type { DelegatedWork, DelegationHost } from './delegation-host.js'
import { newAssistantAgentFolder } from './assistant-home.js'
import { AgentStartGates, agentStartGateError } from './agent-start-gates.js'
import { AgentConsents } from './agent-consents.js'
import { AgentChoices } from './agent-choices.js'
import { AgentStartRequests } from './agent-start-requests.js'
import type { RemoteAgents } from './remote-agents.js'
import {
  ASK_THE_PERSON,
  ASSISTANT_PLACE,
  agentStartPending,
  agentStartPersonText,
  assistantPlace,
  type StartProgress,
} from './start-agent-terms.js'
import { realOs } from '../os/real.js'
import { call, FILL } from '../call-shape.js'
import { notStartedLine, startedLine } from '../start-texts.js'

// Moved to the terms start_agent's modules share (#428); still importable from here
export { ASK_THE_PERSON, agentStartPending, agentStartPersonText } from './start-agent-terms.js'

/** What start_agent reaches of the rest of the delegation flow (`DelegationFlow`): the child's run, its wait, its answers */
export type StartAgentDelegations = {
  /** `DelegationFlow.delegate`: the one way a session is given work */
  delegate(w: DelegatedWork): Delegation
  agentWorking(d: Delegation): ChildRunResult
  /** start_agent on a linked machine (#1038) */
  readonly remote: Pick<RemoteAgents, 'startAgent' | 'workingIn'>
}

/**
 * start_agent (#561) and its requests (#673, #686): the setup, the person's consent, the per-project ceiling, the
 * request a card or low memory keeps standing, and the child's start. Moved out of `DelegationFlow` as it was (#850);
 * what it reaches of the rest of the flow is `StartAgentDelegations`, of the manager `DelegationHost`.
 */
export class AgentStartFlow {
  /** Whether a session may start an agent now: its caller's standing and the ceiling (agent-start-gates.ts) */
  private readonly gates: AgentStartGates
  /** The person's consent for a session to start agents (agent-consents.ts) */
  private readonly consents: AgentConsents
  /** A child's worktree branch, and its model and effort checked (agent-choices.ts) */
  private readonly choices: AgentChoices
  /** start_agent requests that outlive their call: a card standing, or memory short (agent-start-requests.ts) */
  private readonly requests: AgentStartRequests

  constructor(
    private readonly host: DelegationHost,
    private readonly flow: StartAgentDelegations,
  ) {
    // Read when counted: the flow makes its children on linked machines after this
    this.gates = new AgentStartGates(host, (projectId) => flow.remote.workingIn(projectId))
    this.consents = new AgentConsents(host)
    this.choices = new AgentChoices(host)
    this.requests = new AgentStartRequests(host, this)
  }

  /** `AgentConsents.agentConsents` (agent-consents.ts), kept on the flow for its callers */
  get agentConsents(): Set<string> {
    return this.consents.agentConsents
  }

  /**
   * A start (#561; design §3, §6): an ordinary session starts another agent in its own project on a task.
   *   1. Who may: an ordinary session of a trusted project (#382), not one deeper than the levels allow (levels.ts).
   *   2. How many: at most `AGENT_CEILING` children run at once in a project, over all its sessions.
   *   3. The person's consent (`ensureAgentConsent`): the project's trust for a `normal` caller (#673), else a card.
   *   4. The child: a visible session in the caller's folder, marked `askedBy` the caller, under the caller's own permission preset.
   *   5. The task goes as mail that needs the child's reply. The call never waits (design §3): once a card stands it answers "pending",
   *      the setup goes on, and the caller hears how it ended by a notice (agent-start-requests.ts).
   */
  async startAgent(callerId: string, opts: StartAgentOpts): Promise<ChildRunResult> {
    // A child on a linked machine (#1038) is made over the link, behind its own card that names the machine
    const machine = opts.machine?.trim()
    if (machine) return this.flow.remote.startAgent(callerId, { ...opts, machine })
    const progress: StartProgress = {}
    const asked = new Promise<ChildRunResult>((resolve) => {
      progress.onAsking = () => {
        if (progress.pairCard && !progress.requestId) return resolve({ ok: true, state: 'pending', sessionId: '', sessionName: '', tool: opts.tool ?? '' })
        const standing = progress.requestId ? this.host.children.agentStarts.get(progress.requestId) : undefined
        if (standing && !standing.ended) resolve({ ...agentStartPending(standing.req, standing.lowMemory), ...(progress.settingUp ? { settingUp: true as const } : {}) })
      }
    })
    const setting = this.setUpAgent(callerId, opts, progress)
    const set = await Promise.race([setting, asked.then((r) => ({ done: r, asked: true }))])
    if ('asked' in set && progress.pairCard && !progress.requestId) {
      // Answered while the pair card stood, before any start request, whose end would tell it: the caller hears it here (design §12)
      void setting.then((r) => {
        if (!progress.requestId) this.tellPairStart(callerId, opts.task, r)
      })
    }
    if ('done' in set) return set.done
    const { d, notice, taskMail } = set
    const result = this.flow.agentWorking(d)
    if (!result.ok) return result
    return { ...result, ...(notice ? { notice } : {}), ...(taskMail ? { taskMail } : {}) }
  }

  /** Everything a start does before the child has its task; `done` is a final answer, otherwise the child works */
  private async setUpAgent(
    callerId: string,
    opts: StartAgentOpts,
    progress: StartProgress,
  ): Promise<{ done: ChildRunResult } | { key: string; d: Delegation; notice: string | undefined; taskMail?: string }> {
    const done = (r: ChildRunResult) => ({ done: r })
    const caller = this.host.meta.get(callerId)
    // The Assistant starts children outside any project (#853); any session in another project (design §6), any other in its own
    const fromAssistant = isAssistantKind(caller?.kind)
    const elsewhere = opts.project && opts.project.id !== caller?.projectId ? opts.project : null
    if (!caller || (!caller.projectId && !fromAssistant && !elsewhere)) return done({ ok: false, error: 'This session belongs to no project, so it cannot start agents.' })
    // How deep sessions may start others (levels.ts): a setting, read now, that no preset opens. A child in another project is at its level 1
    const deep = elsewhere ? null : levelRefusal(caller, this.host.uiPreferences())
    if (deep) return done({ ok: false, error: deep })
    const listed = (id: string | null) => this.host.store.projects.listProjects().find((p) => p.id === id)
    const project = elsewhere ? listed(elsewhere.id) : fromAssistant ? assistantPlace(caller) : listed(caller.projectId)
    if (!project) return done({ ok: false, error: elsewhere ? 'That project is not on this computer.' : 'This session\'s project is no longer registered.' })
    const outside = fromAssistant && !elsewhere
    if (outside && (opts.worktree || opts.branch)) {
      return done({ ok: false, error: `A session the Assistant starts works outside any project, so it has no worktree. Start it without one, or mail the work to a project's session: ${call('mail', 'send', { to: FILL, text: FILL })}.` })
    }
    const untrusted = outside ? null : this.host.trustGate(callerId, project.id, 'starting agents')
    if (untrusted) return done({ ok: false, error: untrusted })
    const tool = opts.tool ?? this.host.firstTool(project.defaultTool)
    if (!tool) return done({ ok: false, error: 'No agent adapter is available. Install and configure an agent CLI before starting an agent.' })
    const adapter = this.host.adapters.get(tool)
    if (!adapter) return done({ ok: false, error: `No agent named "${tool}" here. Installed tools: ${[...this.host.adapters.keys()].join(', ') || 'none'}.` })
    // The Assistant's child launches with no project's trust (#2577): a tool that cannot keep its folder's files out is refused before any card
    if (outside) {
      const asked = { permissionPreset: caller.permissionPreset, projectTrusted: false }
      if (launchRefusal(adapter.capabilities, adapter.descriptor.label, asked)) {
        const can = [...this.host.adapters.values()].filter((a) => !launchRefusal(a.capabilities, a.descriptor.label, asked)).map((a) => a.descriptor.name)
        return done({ ok: false, error: `${adapter.descriptor.label} cannot run a session outside any project${can.length ? `; start it with tool ${can.map((n) => `"${n}"`).join(' or ')}` : ''}.` })
      }
    }
    const full = this.agentCeilingError(callerId, project.id)
    if (full) return done({ ok: false, error: full })
    // The model named, else the person's for the difficulty named (#729), else the project's remembered one (#107)
    const { model, effort, difficulty, fellBack } = agentChoice(
      opts, outside ? undefined : this.host.store.projects.projectToolDefaults(project.id)[tool], this.host.uiPreferences().agentModels?.[tool], adapter.descriptor.label,
    )
    // A setting's choice is checked as a named one is: a model retired since it was picked is refused with the list.
    // The caller never named it, so the remedy it reads is to tell the person or name a model, not to leave it out
    const setting = difficulty ? `the person's choice for ${difficulty} work in Settings → Agents` : ''
    const checked = await this.agentChoiceError(
      tool, difficulty ? model : opts.model, difficulty ? effort : opts.effort, model,
      difficulty ? `name a model (it is ${setting})` : undefined,
    )
    if (checked.error) {
      // Only what the setting chose: an effort the caller named with a difficulty is the caller's own
      const theirs = difficulty && (checked.on === 'model' || !opts.effort)
      return done({ ok: false, error: checked.error + (theirs ? ` That is ${setting}: tell them, or name a model.` : '') })
    }
    // Rides with the answer as the unchecked choice does: a model the person did not pick for this work is said (#2350)
    const unchecked = [fellBack, checked.unchecked].filter(Boolean).join('; ') || undefined
    const found = await adapter.detect()
    if (!found.installed || !found.loggedIn) return done({ ok: false, error: `${adapter.descriptor.label} cannot take the task: ${found.detail}. ${ASK_THE_PERSON}` })
    /*
     * The name the child starts with and the words its branch is made of (#861): the caller's short name, or the task
     * from the first word that tells it apart from this caller's other children
     */
    const given = givenAgentName(opts.name)
    const siblings = [...this.host.meta.values()].filter((s) => s.askedBy === callerId).map((s) => s.name)
    const basis = given ?? distinguishingText(opts.task, siblings)
    // A new worktree (part 2): its branch is settled before the card, which names it
    const worktree = opts.worktree || opts.branch ? await this.agentWorktreeBranch(project, opts, basis) : null
    if (worktree && 'error' in worktree) return done({ ok: false, error: worktree.error })
    // A worktree child is named by its branch, as every worktree session is, unless the caller named it
    const name = given ?? (worktree ? undefined : agentName(basis))

    const detail: Extract<ApprovalDetail, { kind: 'agent_start' }> = {
      kind: 'agent_start',
      project: { id: project.id, name: project.name },
      tool: adapter.descriptor.label,
      ...(model ? { model } : {}),
      ...(difficulty ? { difficulty } : {}),
      preset: caller.permissionPreset,
      ...(worktree ? { worktree: { branch: worktree.branch } } : {}),
      text: taskLine(opts.task),
      ...(given ? { name: given } : {}),
    }
    const choice = {
      tool,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(worktree ? { worktreeBranch: worktree.branch } : {}),
      task: opts.task,
      ...(unchecked ? { unchecked } : {}),
      ...(opts.lsp !== undefined ? { lsp: opts.lsp } : {}),
      ...(name ? { name } : {}),
    }
    // Another project: the person's pair card first, the first time for the pair (design §6), and once per project for a caller outside any (§12)
    if (elsewhere?.consent) {
      const unwatch = this.host.hostCards.watchRaised(callerId, () => {
        progress.pairCard = true
        progress.onAsking?.()
      })
      const pair = await this.host.ensureProjectAccess(callerId, project.id, 'delegate', { text: opts.task }).finally(unwatch)
      if (!pair.ok) return done({ ok: false, error: pair.error })
    }
    let request: AgentStartRequest | undefined
    const consent = await this.ensureAgentConsent(callerId, detail, undefined, (requestId) => {
      request = { requestId, callerId, projectId: project.id, ...choice, detail }
      this.openAgentStart(request)
      progress.requestId = requestId
      progress.onAsking?.()
    })
    if (!consent.ok) {
      // The host is leaving (a swap or a quit), not the person answering: the request stays stored, and the next host
      // raises the card again (#673)
      if (request && consent.why === 'withdrawn' && this.host.disposing) return done(agentStartPending(request))
      if (request) {
        // Withdrawn for a reason of its own (trust revoked, the caller withdrew it): that reason is the answer
        const ended = this.host.children.agentStarts.get(request.requestId)?.ended
        if (ended && 'error' in ended) return done({ ok: false, error: ended.error })
        const how = consent.why === 'denied' ? 'denied' : 'withdrawn'
        this.endAgentStart(request.requestId, { error: consent.error, person: agentStartPersonText(request, how), onCard: consent.why === 'denied' })
      }
      return done(consent)
    }
    /*
     * Memory (#686): allowed, but the machine has no room for another agent now. Queued, not refused (owner decision
     * 2026-10-15): the call answers "pending" with a handle at once, the person reads why in this session, and the
     * child starts when memory recovers, with its task written. A start that had no card gets a request of its own here.
     */
    const short = await this.memoryShort()
    if (short) {
      const req = request ?? { requestId: `ag-${randomUUID()}`, callerId, projectId: project.id, ...choice, detail }
      return done(this.queueAgentStart(req, short))
    }
    // A new worktree is set up before its session starts, which can take minutes: the call answers "pending" now (design §3) and the
    // caller hears how it ended by a notice, as after a card
    if (worktree && !request) {
      request = { requestId: `ag-${randomUUID()}`, callerId, projectId: project.id, ...choice, detail }
      this.openAgentStart(request)
      progress.requestId = request.requestId
      progress.settingUp = true
      progress.onAsking?.()
    }
    // A handoff while the card stood moved the request to the session that took over (#693): the child is that session's
    const r = await this.createAgentChild(request?.callerId ?? callerId, { id: project.id, name: project.name, path: project.path }, choice, progress, request?.detail.preset, request?.requestId)
    if (request) {
      if ('key' in r) this.endAgentStart(request.requestId, { childId: r.d.sessionId, ...(r.taskMail ? { taskMail: r.taskMail } : {}), ...(r.notice ? { note: r.notice } : {}) })
      else {
        const error = r.done.ok ? 'No session was created.' : r.done.error
        this.endAgentStart(request.requestId, { error, person: agentStartPersonText(request, 'failed', error) })
      }
    }
    return r
  }

  /**
   * The child itself, once the person (or the project's trust) allowed it (#561, #673): counted again, made in the
   * caller's folder or a new worktree, named, and given the task. A card may have stood for hours, so what the start
   * rests on is read again first (#673): the caller is still here, its project still trusted, it is still above
   * the agent depth (#867), and its preset is no higher than the one the person read on the card (`approvedPreset`).
   *
   * **The place is taken before the first wait** (#673): the ceiling is checked and a place reserved in one
   * synchronous step (`agentStartReserved`), held until the child's delegation counts it or the start fails. Checked
   * and counted on either side of `createSession`, eight calls at once all passed a ceiling of four.
   */
  async createAgentChild(
    callerId: string,
    project: { id: string; name: string; path: string },
    choice: Pick<AgentStartRequest, 'tool' | 'model' | 'effort' | 'worktreeBranch' | 'task' | 'unchecked' | 'lsp' | 'name'>,
    progress: StartProgress,
    approvedPreset?: PermissionPreset,
    /** The start request this child is made for, if one stood: withdrawn while the child is made, it gets no task (#839) */
    requestId?: string,
  ): Promise<{ done: ChildRunResult } | { key: string; d: Delegation; notice: string | undefined; taskMail?: string }> {
    const done = (r: ChildRunResult) => ({ done: r })
    const refused = agentStartGateError(this.host, callerId, project.id)
    if (refused) return done({ ok: false, error: refused })
    const caller = this.host.meta.get(callerId)!
    if (approvedPreset && !presetWithin(caller.permissionPreset, approvedPreset)) {
      return done({
        ok: false,
        error:
          `This session's permissions were raised to ${caller.permissionPreset} after the person allowed a session with ${approvedPreset}, ` +
          `so none was started. Start it again if it is still needed, ${call('sessions', 'start', { task: FILL })}: the person decides on the new permissions. ${ASK_THE_PERSON}`,
      })
    }
    const { tool, model, effort, unchecked } = choice
    const worktree = choice.worktreeBranch ? { branch: choice.worktreeBranch } : null
    // The card may have stood a while: counted again, and the place taken now
    const place = this.reservePlace(callerId, project.id)
    if ('error' in place) return done({ ok: false, error: place.error })
    const { release } = place
    try {
      return await this.createReservedChild(
        callerId,
        caller,
        project,
        { tool, model, effort, unchecked, task: choice.task, ...(choice.lsp !== undefined ? { lsp: choice.lsp } : {}), ...(choice.name ? { name: choice.name } : {}) },
        worktree,
        progress,
        release,
        requestId,
      )
    } finally {
      release()
    }
  }

  /** `AgentStartGates.reservePlace` (agent-start-gates.ts), kept on the flow for its callers */
  reservePlace(...a: Parameters<AgentStartGates['reservePlace']>): ReturnType<AgentStartGates['reservePlace']> {
    return this.gates.reservePlace(...a)
  }

  /**
   * A session made for a child or a fork whose gates no longer pass once it exists: it gets no task, named for what it
   * was made for, and goes to the session archive (a worktree stays, as for any archived session); the call reads why. A session
   * the session archive refuses has its process stopped instead, and the call says so.
   */
  async abandonChild(child: SessionInfo, why: string, name?: string): Promise<{ ok: false; error: string }> {
    if (name) this.host.rename(child.id, name)
    const called = this.host.meta.get(child.id)?.name ?? child.name
    try {
      await this.host.trashSession(child.id)
      return { ok: false, error: `${why} The session "${called}" made for it got no task and was archived.` }
    } catch (e) {
      const running = this.host.handles.has(child.id)
      let stopped = running && (await this.host.sleepSession(child.id).catch(() => false))
      // A fresh session has no turn to wait out: one sleep refuses is stopped all the same
      const h = this.host.handles.get(child.id)
      if (running && !stopped && h) {
        this.host.handles.delete(child.id)
        this.host.running.delete(child.id)
        this.host.emit({ type: 'session_live', sessionId: child.id, live: false, reason: 'asleep' })
        stopped = await h.dispose().then(() => true, () => false)
      }
      const left = !running ? 'no process of its was running' : stopped ? 'its process was stopped' : 'its process could not be stopped'
      return {
        ok: false,
        error: `${why} The session "${called}" [${child.id}] made for it got no task, but could not be archived (${(e as Error).message}); ${left}. Tell the person.`,
      }
    }
  }

  /** The rest of `createAgentChild`, with its place reserved; `release` once the delegation counts the child */
  private async createReservedChild(
    callerId: string,
    caller: SessionInfo,
    project: { id: string; name: string; path: string },
    choice: { tool: string; model?: string; effort?: string; unchecked?: string; task: string; lsp?: boolean; name?: string },
    worktree: { branch: string } | null,
    progress: StartProgress,
    release: () => void,
    requestId?: string,
  ): Promise<{ done: ChildRunResult } | { key: string; d: Delegation; notice: string | undefined; taskMail?: string }> {
    const done = (r: ChildRunResult) => ({ done: r })
    const { tool, model, effort, unchecked } = choice

    // The caller's own folder (a worktree session's is its worktree), so the two work on the same files; or a new
    // worktree of the project's repository (part 2), which createSession makes in the worktree root
    // The Assistant's child: a folder of its own, never the Assistant's (#994)
    const scratch = project.id === ASSISTANT_PLACE ? newAssistantAgentFolder() : null
    // A child in another project works in that project's folder, and its worktree forks from that project's trunk
    const home = project.id === caller.projectId
    const cwd = scratch ?? (worktree || !home ? project.path : (this.host.store.sessions.sessionCwd(callerId) ?? caller.worktree?.path ?? project.path))
    let child: SessionInfo
    let setupProblems: string[] = []
    let forkNote: string | undefined
    try {
      child = await this.host.createSession({
        onSetupProblems: (problems) => (setupProblems = problems),
        onWorktreeBase: (note) => (forkNote = note),
        // The Assistant's children have no project (#853)
        projectId: project.id === ASSISTANT_PLACE ? null : project.id,
        cwd,
        tool,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        // Never above the caller (#561): the caller's own preset, which the caller cannot change for it afterwards
        permissionPreset: caller.permissionPreset,
        askedBy: callerId,
        // Code intelligence (#686): off for a child unless its caller asked for it
        ...(choice.lsp !== undefined ? { lsp: choice.lsp } : {}),
        /*
         * A worktree forks from what the caller works on: its own branch when it is a worktree session itself, so
         * the child starts from the caller's work; otherwise the project's trunk, as the new-session window does
         */
        ...(worktree ? { worktree: true, worktreeBranch: worktree.branch, ...(home && caller.worktree ? { worktreeBase: caller.worktree.branch } : {}) } : {}),
      })
    } catch (e) {
      // No session owns the child's folder: it goes with the failed start
      if (scratch) await realOs().files.promises.rm(scratch, { recursive: true, force: true }).catch(() => {})
      return done({ ok: false, error: `Could not start the session: ${(e as Error).message}` })
    }
    // Making the session took a while: what the start rests on is read again, with no wait before the delegation
    const callerNow = this.host.meta.get(callerId)
    const withdrawn = requestId ? this.host.children.agentStarts.get(requestId)?.ended : undefined
    const late = (withdrawn && 'error' in withdrawn ? `The request was withdrawn while its session was being made. ${withdrawn.error}` : null) ??
      agentStartGateError(this.host, callerId, project.id) ??
      (callerNow && !presetWithin(child.permissionPreset, callerNow.permissionPreset)
        ? `This session's permissions were lowered to ${callerNow.permissionPreset} while the session was being made.`
        : null)
    // A request stored by an older host carries no name: named from its task, as that host did
    const name = choice.name ?? (worktree ? undefined : agentName(choice.task))
    if (late) return done(await this.abandonChild(child, late, name))
    // A worktree session is named by its branch, as every worktree session is, unless the caller named it (#861)
    if (name) this.host.rename(child.id, name)
    const key = `${callerId}>${child.id}`
    const target = { id: project.id, name: project.name, path: child.worktree?.path ?? cwd }
    // What its setup could not do reaches it first, as Centralu's notice (#841 item 3: an agent met a missing `.env` as a failing command)
    if (setupProblems.length) this.host.notice(child.id, worktreeSetupFrame(setupProblems))
    // The task is mail from its starter that needs the child's reply (design §5.3): the delivery gives it as the child's first input
    const mailed = this.host.mailTask(callerId, child, choice.task)
    if ('error' in mailed) return done(await this.abandonChild(child, `Could not give the task to the new session: ${mailed.error}.`))
    const d = this.flow.delegate({ key, callerId, sessionId: child.id, target, agent: true, via: 'start_agent', task: choice.task })
    // The delegation counts the child now
    release()
    const notice = this.host.handles.get(child.id)?.delegationNotice?.()
    return { key, d, notice: [unchecked, forkNote, notice].filter(Boolean).join('; ') || undefined, taskMail: mailed.messageId }
  }

  /** How a start that answered while its pair card stood ended, as Centralu's notice to the caller (W20, or why none started) */
  private tellPairStart(callerId: string, task: string, r: Awaited<ReturnType<AgentStartFlow['setUpAgent']>>): void {
    if ('done' in r) {
      if (!r.done.ok) this.host.notice(callerId, notStartedLine(task, r.done.error))
      return
    }
    const child = this.host.meta.get(r.d.sessionId)
    if (!child) return
    const project = this.host.store.projects.listProjects().find((p) => p.id === child.projectId)?.name ?? null
    this.host.notice(callerId, startedLine({ session: { id: child.id, name: child.name }, ...(r.taskMail ? { taskMail: r.taskMail } : {}), ...(r.notice ? { note: r.notice } : {}), project, machine: null, worktree: !!child.worktree }))
  }

  /** `AgentChoices.agentWorktreeBranch` (agent-choices.ts), kept on the flow for its callers */
  agentWorktreeBranch(...a: Parameters<AgentChoices['agentWorktreeBranch']>): ReturnType<AgentChoices['agentWorktreeBranch']> {
    return this.choices.agentWorktreeBranch(...a)
  }

  /** `AgentStartGates.agentCeilingError` (agent-start-gates.ts), kept on the flow for its callers */
  agentCeilingError(...a: Parameters<AgentStartGates['agentCeilingError']>): ReturnType<AgentStartGates['agentCeilingError']> {
    return this.gates.agentCeilingError(...a)
  }

  /** `AgentChoices.agentChoiceError` (agent-choices.ts), kept on the flow for its callers */
  private agentChoiceError(...a: Parameters<AgentChoices['agentChoiceError']>): ReturnType<AgentChoices['agentChoiceError']> {
    return this.choices.agentChoiceError(...a)
  }

  /** `AgentConsents.ensureAgentConsent` (agent-consents.ts), kept on the flow for its callers */
  ensureAgentConsent(...a: Parameters<AgentConsents['ensureAgentConsent']>): ReturnType<AgentConsents['ensureAgentConsent']> {
    return this.consents.ensureAgentConsent(...a)
  }

  /** `AgentConsents.agentConsentFrom` (agent-consents.ts), kept on the flow for its callers */
  agentConsentFrom(...a: Parameters<AgentConsents['agentConsentFrom']>): ReturnType<AgentConsents['agentConsentFrom']> {
    return this.consents.agentConsentFrom(...a)
  }

  /** `AgentStartRequests.openAgentStart` (agent-start-requests.ts), kept on the flow for its callers */
  private openAgentStart(...a: Parameters<AgentStartRequests['openAgentStart']>): ReturnType<AgentStartRequests['openAgentStart']> {
    return this.requests.openAgentStart(...a)
  }

  /** `AgentStartRequests.endAgentStart` (agent-start-requests.ts), kept on the flow for its callers */
  private endAgentStart(...a: Parameters<AgentStartRequests['endAgentStart']>): ReturnType<AgentStartRequests['endAgentStart']> {
    return this.requests.endAgentStart(...a)
  }

  /** `AgentStartRequests.withdrawAgentStart` (agent-start-requests.ts), kept on the flow for its callers */
  withdrawAgentStart(...a: Parameters<AgentStartRequests['withdrawAgentStart']>): ReturnType<AgentStartRequests['withdrawAgentStart']> {
    return this.requests.withdrawAgentStart(...a)
  }

  /** `AgentStartRequests.resumeAgentStart` (agent-start-requests.ts), kept on the flow for its callers */
  resumeAgentStart(...a: Parameters<AgentStartRequests['resumeAgentStart']>): ReturnType<AgentStartRequests['resumeAgentStart']> {
    return this.requests.resumeAgentStart(...a)
  }

  /** `AgentStartRequests.memoryShort` (agent-start-requests.ts), kept on the flow for its callers */
  memoryShort(...a: Parameters<AgentStartRequests['memoryShort']>): ReturnType<AgentStartRequests['memoryShort']> {
    return this.requests.memoryShort(...a)
  }

  /** `AgentStartRequests.lowMemory` (agent-start-requests.ts), kept on the flow for its callers */
  lowMemory(...a: Parameters<AgentStartRequests['lowMemory']>): ReturnType<AgentStartRequests['lowMemory']> {
    return this.requests.lowMemory(...a)
  }

  /** `AgentStartRequests.queueAgentStart` (agent-start-requests.ts), kept on the flow for its callers */
  private queueAgentStart(...a: Parameters<AgentStartRequests['queueAgentStart']>): ReturnType<AgentStartRequests['queueAgentStart']> {
    return this.requests.queueAgentStart(...a)
  }

  /** `AgentStartRequests.restoreAgentStarts` (agent-start-requests.ts), kept on the flow for its callers */
  restoreAgentStarts(...a: Parameters<AgentStartRequests['restoreAgentStarts']>): ReturnType<AgentStartRequests['restoreAgentStarts']> {
    return this.requests.restoreAgentStarts(...a)
  }
}
