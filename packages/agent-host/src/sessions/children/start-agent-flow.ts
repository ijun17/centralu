import { launchRefusal } from '@cc/protocol'
import { agentChoice, agentName, distinguishingText, givenAgentName } from '../start-agent.js'
import type { Interruption, SessionInfo, ToolName } from '@cc/protocol'
import type { TurnProgress } from '../transcript-view.js'

import type { SessionCore } from '../session-core.js'
import type { ToolRegistry } from '../tool-registry.js'
import { newAssistantAgentFolder } from '../../data-dir.js'
import { agentStartGateError, type AgentStartGateHost } from '../agent-start-gates.js'
import { AgentChoices, type AgentChoicesHost, type StartAgentOpts } from './agent-choices.js'
import { ASSISTANT_PLACE, assistantPlace } from '../start-agent-terms.js'
import { realOs } from '../../os/real.js'
import { startFailedOf } from '../start-facts.js'
import { NO_AGENT_ADAPTER } from '../../kernel/tool-answers.js'
import type { SessionStarts } from '../session-start.js'
import type { SessionsModules } from '../other-modules.js'

/**
 * What start_agent and agent_session come back with (#561) — rendered for the model by runCentraluTool.
 *
 *   done      the turn the caller gave it ended; `answer` is its final text, cut in the middle when long
 *   working   still running past the wait's bound (or not waited on)
 *   at_rest   nothing the caller gave it is running (agent_session status/wait); `answer` is its last final text
 *   asking    the turn the caller gave it waits on a card, which only the person answers (#2633)
 *   busy      the session is busy with a turn that is not the caller's: nothing was sent, the choices are listed (#677)
 *   stopped   agent_session stop ended the turn
 *   deleted   agent_session delete put a child in the session archive; worktree children also report branch cleanup
 *   pending   no session yet (#673): the start waits on the person's card. `sessionId` is the request's handle, which
 *             agent_session follows (status, wait) or withdraws (stop) until the person answers
 */
export type ChildRunResult =
  | ({
      ok: true
      sessionId: string
      sessionName: string
      tool: string
      notice?: string
      /** The mail a start gave the child its task as (#2633), which needs the child's reply */
      taskMail?: string
    } & (
      /**
       * `cleanUp` (#690): the caller's own child, its work over, so the answer names its delete. Not for a session it
       * only observes or reads under `auto`, a turn cut short, or a report still owed over its background work
       */
      | { state: 'done'; answer: string; readable: string[]; outside: string[]; cleanUp?: boolean }
      | { state: 'working'; progress?: TurnProgress }
      | { state: 'at_rest'; answer: string; sessionState: string; interruption?: Interruption; cleanUp?: boolean }
      | { state: 'stopped' }
      /** No session yet (#673): the person has not answered the card */
      | { state: 'pending' }
      | { state: 'deleted'; branch?: undefined; setAside?: undefined; warning?: undefined; note?: undefined }
      | { state: 'deleted'; branch: string; warning?: string; note?: string; setAside: { changedFiles: number; commits: number } }
    ))
  | { ok: false; error: string }

/** A child made and given its task: it works, and its reply comes to its starter by mail (design §5.3) */
type AgentChildMade = { child: { id: string; name: string; tool: string }; notice: string | undefined; taskMail: string }

/** What a child is made with: the start's checked choices */
type AgentChoice = { tool: string; model?: string; effort?: string; worktreeBranch?: string; task: string; unchecked?: string; lsp?: boolean; name?: string }

/** What a start reaches of the sessions: its choices' and its gate's, and the child's making */
export type AgentStartFlowHost = AgentChoicesHost &
  AgentStartGateHost &
  Pick<SessionCore, 'adapters' | 'meta' | 'store'> &
  Pick<ToolRegistry, 'firstTool'> &
  Pick<SessionStarts, 'createSession'> & {
    /*
     * Typed here, each as its owner declares it: each owner's file imports back into this one through session-events.ts and
     * the children's front door, and a type import is an import to the cycle rule
     */
    /** `SessionSettings.rename` */
    rename: (sessionId: string, name: string) => void
  }

/**
 * start_agent (#561, #686): the setup and the child's start, with no card (owner 12-06: starting a child asks nothing).
 * What it reaches of the sessions is `AgentStartFlowHost`.
 */
export class AgentStartFlow {
  /** A child's worktree branch, and its model and effort checked (agent-choices.ts) */
  private readonly choices: AgentChoices

  constructor(
    private readonly host: AgentStartFlowHost,
    private readonly modules: () => Pick<SessionsModules, 'mail' | 'preferences' | 'projects'>,
  ) {
    this.choices = new AgentChoices(host, modules)
  }

  /**
   * A start on this computer (#561; design §3, §6): in its own project, another or none. A start on a linked machine is the
   * remote implementation's (remote-agents.ts):
   *   1. Who may: an ordinary session of a trusted project (#382), not one deeper than the levels allow (levels.ts).
   *   2. The child: a visible session in the caller's folder, marked `askedBy` the caller, under the caller's own permission preset.
   *   3. The task goes as mail that needs the child's reply. A start in a new worktree answers W20 once its child runs.
   */
  async startAgent(callerId: string, opts: StartAgentOpts): Promise<ChildRunResult> {
    const set = await this.setUpAgent(callerId, opts)
    if ('done' in set) return set.done
    const { child, notice, taskMail } = set
    return { ok: true, state: 'working', sessionId: child.id, sessionName: child.name, tool: child.tool, taskMail, ...(notice ? { notice } : {}) }
  }

  /** Everything a start does before the child has its task; `done` is a final answer, otherwise the child works */
  private async setUpAgent(callerId: string, opts: StartAgentOpts): Promise<{ done: ChildRunResult } | AgentChildMade> {
    const done = (r: ChildRunResult) => ({ done: r })
    const caller = this.host.meta.get(callerId)
    /*
     * Its own project, or none for a session outside any project (the Assistant and its children, #853; for the Assistant's child provisional,
     * owner question); the Assistant in any other project too (owner 12-05 B-21: the role table lets no other session name one)
     */
    if (!caller) return done({ ok: false, error: this.host.startTexts.askerGone })
    const elsewhere = opts.project && opts.project.id !== caller.projectId ? opts.project : null
    const listed = (id: string | null) => this.host.store.projects.listProjects().find((p) => p.id === id)
    const outside = !caller.projectId && !elsewhere
    const project = elsewhere ? listed(elsewhere.id) : outside ? assistantPlace(caller) : listed(caller.projectId)
    if (!project) return done({ ok: false, error: this.host.startTexts.startProjectGone(!!elsewhere) })
    // A session outside any project has no repository to make a worktree of: it starts without one, and the answer says so
    const noWorktree = outside && (opts.worktree || opts.branch) ? this.host.startTexts.startNoWorktree : undefined
    // Trust and level. The trust is read again where the child's session is made (`SessionStarts.untrusted`, #2643), through the same gate (`trustGate`)
    const gated = agentStartGateError(this.host, this.modules, callerId, project.id)
    if (gated) return done({ ok: false, error: gated })
    // The Assistant's child launches with no project's trust (#2577): a tool that cannot keep its folder's files out cannot run it
    const runsOutside = (t: ToolName) => {
      const a = this.host.adapters.get(t)
      return !!a && !launchRefusal(a.capabilities, a.descriptor.label, { projectTrusted: false })
    }
    const preferred = this.host.firstTool(project.defaultTool)
    // None named outside any project: the caller's tool where it can run, else the first that can; a named one is refused below
    const tool = opts.tool ?? (outside && preferred && !runsOutside(preferred) ? ([...this.host.adapters.keys()].find(runsOutside) ?? preferred) : preferred)
    if (!tool) return done({ ok: false, error: NO_AGENT_ADAPTER })
    const adapter = this.host.adapters.get(tool)
    if (!adapter) return done({ ok: false, error: this.host.startTexts.startNoTool(tool, [...this.host.adapters.keys()]) })
    if (outside && !runsOutside(tool)) {
      return done({ ok: false, error: this.host.startTexts.startCannotOutside(adapter.descriptor.label, [...this.host.adapters.keys()].filter(runsOutside)) })
    }
    // The model named, else the person's for the difficulty named (#729), else the project's remembered one (#107)
    const { model, effort, difficulty, fellBack } = agentChoice(
      opts, outside ? undefined : this.host.store.projects.projectToolDefaults(project.id)[tool], this.modules().preferences.store.uiPreferences().agentModels?.[tool], adapter.descriptor.label,
    )
    // A setting's choice is checked as a named one is: a model retired since it was picked is refused with the list.
    // The caller never named it, so the remedy it reads is to tell the person or name a model, not to leave it out
    const checked = await this.agentChoiceError(
      tool, difficulty ? model : opts.model, difficulty ? effort : opts.effort, model,
      difficulty ? this.host.startTexts.startSettingRemedy(difficulty) : undefined,
    )
    if (checked.error) {
      // Only what the setting chose: an effort the caller named with a difficulty is the caller's own
      const theirs = difficulty && (checked.on === 'model' || !opts.effort)
      return done({ ok: false, error: theirs ? this.host.startTexts.startSettingRefused(checked.error, difficulty) : checked.error })
    }
    // Rides with the answer as the unchecked choice does: a model the person did not pick for this work is said (#2350)
    const unchecked = [noWorktree, fellBack, checked.unchecked].filter(Boolean).join('; ') || undefined
    const found = await adapter.detect()
    if (!found.installed || !found.loggedIn) return done({ ok: false, error: this.host.startTexts.startCannotTake(adapter.descriptor.label, found.detail) })
    /*
     * The name the child starts with and the words its branch is made of (#861): the caller's short name, or the task
     * from the first word that tells it apart from this caller's other children
     */
    const given = givenAgentName(opts.name)
    const siblings = [...this.host.meta.values()].filter((s) => s.askedBy === callerId).map((s) => s.name)
    const basis = given ?? distinguishingText(opts.task, siblings)
    // A new worktree (part 2): its branch is settled first
    const worktree = !noWorktree && (opts.worktree || opts.branch) ? await this.agentWorktreeBranch(project, opts, basis) : null
    if (worktree && 'error' in worktree) return done({ ok: false, error: worktree.error })
    // A worktree child is named by its branch, as every worktree session is, unless the caller named it
    const name = given ?? (worktree ? undefined : agentName(basis))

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
    // A start in a new worktree answers once the worktree is made and set up and the child runs, with its id (design §13 W20)
    return this.createAgentChild(callerId, { id: project.id, name: project.name, path: project.path }, choice)
  }

  /**
   * The child itself (#561): made in the caller's folder or a new worktree, named, and given the task, at the caller's
   * own preset. A target that changed since the start's checks fails with its own error
   */
  private async createAgentChild(
    callerId: string,
    project: { id: string; name: string; path: string },
    choice: AgentChoice,
  ): Promise<{ done: ChildRunResult } | AgentChildMade> {
    const done = (r: ChildRunResult) => ({ done: r })
    const caller = this.host.meta.get(callerId)!
    const { tool, model, effort, unchecked } = choice
    const worktree = choice.worktreeBranch ? { branch: choice.worktreeBranch } : null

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
        // The caller's own (#561): a preset the caller cannot change for it afterwards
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
      return done({ ok: false, error: this.host.startTexts.couldNotStart(startFailedOf(e)) })
    }
    // A worktree session is named by its branch, as every worktree session is, unless the caller named it (#861)
    if (choice.name) this.host.rename(child.id, choice.name)
    // What its setup could not do reaches it first, as Centralu's notice (#841 item 3: an agent met a missing `.env` as a failing command)
    if (setupProblems.length) this.modules().mail.view.notice(child.id, this.host.startTexts.worktreeSetup(setupProblems))
    // The task is mail from its starter that needs the child's reply (design §5.3): the delivery gives it as the child's first input
    const mailed = this.modules().mail.view.mailTask(callerId, child, choice.task)
    // Its error as it is: the session stays, the caller's child (owner 12-05 Q2)
    if ('error' in mailed) return done({ ok: false, error: mailed.error })
    const made = { id: child.id, name: this.host.meta.get(child.id)?.name ?? child.name, tool: child.tool }
    return { child: made, notice: [unchecked, forkNote].filter(Boolean).join('; ') || undefined, taskMail: mailed.messageId }
  }

  /** `AgentChoices.agentWorktreeBranch` (agent-choices.ts), kept on the flow for its callers */
  agentWorktreeBranch(...a: Parameters<AgentChoices['agentWorktreeBranch']>): ReturnType<AgentChoices['agentWorktreeBranch']> {
    return this.choices.agentWorktreeBranch(...a)
  }

  /** `AgentChoices.agentChoiceError` (agent-choices.ts), kept on the flow for its callers */
  private agentChoiceError(...a: Parameters<AgentChoices['agentChoiceError']>): ReturnType<AgentChoices['agentChoiceError']> {
    return this.choices.agentChoiceError(...a)
  }
}
