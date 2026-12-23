import type { SessionSettings } from '../session-settings.js'
import type { StartTexts } from '../start-facts.js'
import { isAssistantKind, launchRefusal } from '@cc/protocol'
import { agentChoice, agentName, distinguishingText, givenAgentName } from '../start-agent.js'
import type { SessionInfo, ToolName } from '@cc/protocol'
import type { SessionStarts } from '../port.js'
import type { AskedStart, ChildRunResult } from '../ports.js'
import type { SessionCore } from '../session-core.js'
import type { ToolRegistry } from '../tool-registry.js'
import type { ToolQueries } from '../tool-queries.js'
import { newAssistantAgentFolder } from '../../data-dir.js'
import { agentStartGateError } from '../agent-start-gates.js'
import { AgentChoices, type StartAgentOpts } from './agent-choices.js'
import { ASSISTANT_PLACE, assistantPlace, START_AGENT_MODEL_CHECK_MS } from '../start-agent-terms.js'
import { realOs } from '../../os/real.js'
import { startFailedOf } from '../start-facts.js'
import { NO_AGENT_ADAPTER } from '../../kernel/tool-answers.js'
import type { SessionsModules } from '../other-modules.js'

type AgentChildMade = { child: { id: string; name: string; tool: string }; notice: string | undefined; taskMail: string }

type AgentChoice = { tool: string; model?: string; effort?: string; worktreeBranch?: string; task: string; unchecked?: string; lsp?: boolean; name?: string } & AskedStart

export type AgentStartFlowHost = Pick<SessionCore, 'adapters' | 'meta' | 'store'> & { readonly startTexts: StartTexts }

export type AgentStartFlowOwn = {
  readonly sessionSettings: Pick<SessionSettings, 'rename'>
  readonly starts: Pick<SessionStarts, 'createSession'>
  readonly toolQueries: Pick<ToolQueries, 'modelsWithin' | 'sameModelFor'>
  readonly toolRegistry: Pick<ToolRegistry, 'detect' | 'firstTool'>
}

export class AgentStartFlow {
  private readonly choices: AgentChoices

  constructor(
    private readonly host: AgentStartFlowHost,
    private readonly own: () => AgentStartFlowOwn,
    private readonly modules: () => Pick<SessionsModules, 'mail' | 'preferences' | 'projects'>,
  ) {
    this.choices = new AgentChoices(host, own, modules)
  }

  async startAgent(callerId: string, opts: StartAgentOpts): Promise<ChildRunResult> {
    const set = await this.setUpAgent(callerId, opts)
    if ('done' in set) return set.done
    const { child, notice, taskMail } = set
    return { ok: true, state: 'working', sessionId: child.id, sessionName: child.name, tool: child.tool, taskMail, ...(notice ? { notice } : {}) }
  }

  private async setUpAgent(callerId: string, opts: StartAgentOpts): Promise<{ done: ChildRunResult } | AgentChildMade> {
    const done = (r: ChildRunResult) => ({ done: r })
    const caller = this.host.meta.get(callerId)
    if (!caller) return done({ ok: false, error: this.host.startTexts.askerGone })
    const elsewhere = opts.project && opts.project.id !== caller.projectId ? opts.project : null
    const listed = (id: string | null) => this.host.store.projects.listProjects().find((p) => p.id === id)
    const outside = !caller.projectId && !elsewhere
    const project = elsewhere ? listed(elsewhere.id) : outside ? assistantPlace(caller) : listed(caller.projectId)
    if (!project) return done({ ok: false, error: this.host.startTexts.startProjectGone(!!elsewhere) })
    const noWorktree = outside && (opts.worktree || opts.branch) ? this.host.startTexts.startNoWorktree : undefined
    const gated = agentStartGateError(this.host, this.modules, callerId, project.id)
    if (gated) return done({ ok: false, error: gated })
    const runsOutside = (t: ToolName) => {
      const a = this.host.adapters.get(t)
      return !!a && !launchRefusal(a.capabilities, a.descriptor.label, { projectTrusted: false })
    }
    const preferred = this.own().toolRegistry.firstTool(project.defaultTool)
    const tool = opts.tool ?? (outside && preferred && !runsOutside(preferred) ? ([...this.host.adapters.keys()].find(runsOutside) ?? preferred) : preferred)
    if (!tool) return done({ ok: false, error: NO_AGENT_ADAPTER })
    const adapter = this.host.adapters.get(tool)
    if (!adapter) return done({ ok: false, error: this.host.startTexts.startNoTool(tool, [...this.host.adapters.keys()]) })
    if (outside && !runsOutside(tool)) {
      return done({ ok: false, error: this.host.startTexts.startCannotOutside(adapter.descriptor.label, tool, [...this.host.adapters.keys()].filter(runsOutside)) })
    }
    const listAsked = Date.now()
    const same = await this.own().toolQueries.sameModelFor(opts, tool)
    const { model, effort, difficulty, fellBack } = agentChoice(
      opts, outside ? undefined : this.host.store.projects.projectToolDefaults(project.id)[tool], this.modules().preferences.store.uiPreferences().agentModels?.[tool], adapter.descriptor.label,
      undefined, same,
    )
    const checked = await this.choices.agentChoiceError(
      tool, difficulty ? model : opts.model, difficulty ? effort : opts.effort, model,
      difficulty ? this.host.startTexts.startSettingRemedy(difficulty) : undefined,
      Math.max(0, START_AGENT_MODEL_CHECK_MS - (Date.now() - listAsked)),
    )
    if (checked.error) {
      const theirs = difficulty && (checked.on === 'model' || !opts.effort)
      if (theirs) return done({ ok: false, error: this.host.startTexts.startSettingRefused(checked.error, difficulty) })
      const otherTool = checked.on === 'model' && !opts.tool && !difficulty
      const others = [...this.host.adapters.keys()].filter((t) => t !== tool)
      return done({ ok: false, error: otherTool ? this.host.startTexts.startOtherTool(checked.error, others, isAssistantKind(caller.kind)) : checked.error })
    }
    const unchecked = [noWorktree, fellBack, checked.unchecked].filter(Boolean).join('; ') || undefined
    const found = await this.own().toolRegistry.detect(adapter)
    if (!found.installed || !found.loggedIn) return done({ ok: false, error: this.host.startTexts.startCannotTake(adapter.descriptor.label, found.detail) })
    const given = givenAgentName(opts.name)
    const siblings = [...this.host.meta.values()].filter((s) => s.askedBy === callerId).map((s) => s.name)
    const basis = given ?? distinguishingText(opts.task, siblings)
    const worktree = !noWorktree && (opts.worktree || opts.branch) ? await this.agentWorktreeBranch(project, opts, basis) : null
    if (worktree && 'error' in worktree) return done({ ok: false, error: worktree.error })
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
      ...(opts.startTexts ? { startTexts: opts.startTexts } : {}),
    }
    return this.createAgentChild(callerId, { id: project.id, name: project.name, path: project.path }, choice)
  }

  private async createAgentChild(
    callerId: string,
    project: { id: string; name: string; path: string },
    choice: AgentChoice,
  ): Promise<{ done: ChildRunResult } | AgentChildMade> {
    const done = (r: ChildRunResult) => ({ done: r })
    const caller = this.host.meta.get(callerId)!
    const { tool, model, effort, unchecked } = choice
    const worktree = choice.worktreeBranch ? { branch: choice.worktreeBranch } : null

    const scratch = project.id === ASSISTANT_PLACE ? newAssistantAgentFolder() : null
    const home = project.id === caller.projectId
    const cwd = scratch ?? (worktree || !home ? project.path : (this.host.store.sessions.sessionCwd(callerId) ?? caller.worktree?.path ?? project.path))
    let child: SessionInfo
    let setupProblems: string[] = []
    let forkNote: string | undefined
    try {
      child = await this.own().starts.createSession({
        onSetupProblems: (problems) => (setupProblems = problems),
        onWorktreeBase: (note) => (forkNote = note),
        projectId: project.id === ASSISTANT_PLACE ? null : project.id,
        cwd,
        tool,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        permissionPreset: caller.permissionPreset,
        askedBy: callerId,
        ...(choice.startTexts ? { startTexts: choice.startTexts } : {}),
        ...(choice.lsp !== undefined ? { lsp: choice.lsp } : {}),
        ...(worktree ? { worktree: true, worktreeBranch: worktree.branch, ...(home && caller.worktree ? { worktreeBase: caller.worktree.branch } : {}) } : {}),
      })
    } catch (e) {
      if (scratch) await realOs().files.promises.rm(scratch, { recursive: true, force: true }).catch(() => {})
      return done({ ok: false, error: this.host.startTexts.couldNotStart(startFailedOf(e)) })
    }
    if (choice.name) this.own().sessionSettings.rename(child.id, choice.name)
    if (setupProblems.length) this.modules().mail.view.notice(child.id, this.host.startTexts.worktreeSetup(setupProblems))
    const mailed = this.modules().mail.view.mailTask(callerId, child, choice.task)
    if ('error' in mailed) return done({ ok: false, error: mailed.error })
    const made = { id: child.id, name: this.host.meta.get(child.id)?.name ?? child.name, tool: child.tool }
    return { child: made, notice: [unchecked, forkNote].filter(Boolean).join('; ') || undefined, taskMail: mailed.messageId }
  }

  agentWorktreeBranch(...a: Parameters<AgentChoices['agentWorktreeBranch']>): ReturnType<AgentChoices['agentWorktreeBranch']> {
    return this.choices.agentWorktreeBranch(...a)
  }

  async choiceError(tool: string, model: string | undefined, effort: string | undefined, onModel: string | undefined): Promise<string | null> {
    return (await this.choices.agentChoiceError(tool, model, effort, onModel)).error
  }
}
