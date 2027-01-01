import type { SessionSettings } from '../session-settings.js'
import type { StartTexts } from '../start-facts.js'
import { canStart, isAssistantKind } from '@cc/protocol'
import { agentChoice, agentName, distinguishingText, givenAgentName } from '../start-agent.js'
import type { ProjectInfo, SessionInfo } from '@cc/protocol'
import type { SessionStarts } from '../port.js'
import type { ChildRunResult } from '../ports.js'
import type { SessionCore } from '../session-core.js'
import type { ToolRegistry } from '../tool-registry.js'
import type { ToolQueries } from '../tool-queries.js'
import { newAssistantAgentFolder } from '../../data-dir.js'
import { agentStartGateError } from '../agent-start-gates.js'
import { AgentChoices, type StartAgentOpts } from './agent-choices.js'
import { assistantPlace, START_AGENT_MODEL_CHECK_MS } from '../start-agent-terms.js'
import { realOs } from '../../os/real.js'
import { startFailedOf } from '../start-facts.js'
import type { SessionsModules } from '../other-modules.js'

type NewSession = Parameters<SessionStarts['createSession']>[0]

export type AgentSeat = {
  branch?(basis: string): Promise<{ branch: string } | { error: string }>
  ready(branch: string | undefined): Promise<{ session: Omit<NewSession, 'tool'>; note?: string }>
  undo?(): Promise<unknown>
}

export type AgentStart = {
  caller: { tool: string; siblings: readonly string[]; assistant: boolean }
  asked: Pick<StartAgentOpts, 'task' | 'tool' | 'model' | 'effort' | 'difficulty' | 'lsp' | 'name'>
  settings: Pick<ProjectInfo, 'defaultTool' | 'defaultModels'>
  seat: AgentSeat
  note?: string
}

export type AgentStarted = { child: SessionInfo; note?: string } | { error: string }

export type AgentStartFlowHost = Pick<SessionCore, 'adapters' | 'meta' | 'store'> & { readonly startTexts: StartTexts }

export type AgentStartFlowOwn = {
  readonly sessionSettings: Pick<SessionSettings, 'rename'>
  readonly starts: Pick<SessionStarts, 'createSession'>
  readonly toolQueries: Pick<ToolQueries, 'modelsWithin' | 'sameModelFor'>
  readonly toolRegistry: Pick<ToolRegistry, 'defaultToolFor' | 'detect' | 'toolProblem'>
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
    const refused = (error: string): ChildRunResult => ({ ok: false, error })
    const caller = this.host.meta.get(callerId)
    if (!caller) return refused(this.host.startTexts.askerGone)
    const elsewhere = opts.project && opts.project.id !== caller.projectId ? opts.project : null
    const listed = (id: string | null) => this.host.store.projects.listProjects().find((p) => p.id === id)
    const outside = !caller.projectId && !elsewhere
    const project = elsewhere ? listed(elsewhere.id) : outside ? assistantPlace() : listed(caller.projectId)
    if (!project) return refused(this.host.startTexts.startProjectGone(!!elsewhere))
    const noWorktree = outside && (opts.worktree || opts.branch)
    const gated = agentStartGateError(this.host, this.modules, callerId, project.id)
    if (gated) return refused(gated)
    const by = { askedBy: callerId, ...(opts.startTexts ? { startTexts: opts.startTexts } : {}) }
    const started = await this.start({
      caller: { tool: caller.tool, siblings: [...this.host.meta.values()].filter((s) => s.askedBy === callerId).map((s) => s.name), assistant: isAssistantKind(caller.kind) },
      asked: opts,
      settings: outside ? { defaultTool: null, defaultModels: {} } : this.settingsOf(project.id),
      seat: outside ? scratchSeat(by) : this.projectSeat(caller, project, opts, by),
      ...(noWorktree ? { note: this.host.startTexts.startNoWorktree } : {}),
    })
    if ('error' in started) return refused(started.error)
    const { child, note } = started
    const mailed = this.modules().mail.view.mailTask(callerId, child, opts.task)
    if ('error' in mailed) return refused(mailed.error)
    return { ok: true, state: 'working', sessionId: child.id, sessionName: child.name, tool: child.tool, taskMail: mailed.messageId, ...(note ? { notice: note } : {}) }
  }

  settingsOf(projectId: string): AgentStart['settings'] {
    return { defaultTool: this.own().toolRegistry.defaultToolFor(projectId), defaultModels: this.host.store.projects.projectToolDefaults(projectId) }
  }

  private projectSeat(caller: SessionInfo, project: { id: string; path: string }, opts: StartAgentOpts, by: Pick<NewSession, 'askedBy' | 'startTexts'>): AgentSeat {
    const home = project.id === caller.projectId
    return {
      ...(opts.worktree || opts.branch ? { branch: (basis) => this.choices.agentWorktreeBranch(caller.id, project, opts, basis) } : {}),
      ready: async (branch) => ({
        session: {
          ...by,
          projectId: project.id,
          cwd: branch || !home ? project.path : (caller.folder ?? project.path),
          ...(branch ? { worktree: true, worktreeBranch: branch, ...(home && caller.worktree ? { worktreeBase: caller.worktree.branch } : {}) } : {}),
        },
      }),
    }
  }

  async start({ caller, asked, settings, seat, note }: AgentStart): Promise<AgentStarted> {
    const { startTexts } = this.host
    const picked = settings.defaultTool
    const tool = asked.tool ?? (picked !== null && picked !== caller.tool && (await this.own().toolRegistry.toolProblem(picked)) === null ? picked : caller.tool)
    const adapter = this.host.adapters.get(tool)
    if (!adapter) return { error: startTexts.startNoTool(tool, [...this.host.adapters.keys()]) }
    const listAsked = Date.now()
    const same = await this.own().toolQueries.sameModelFor(asked, tool)
    const { model, effort, difficulty, fellBack } = agentChoice(asked, settings.defaultModels[tool], this.modules().preferences.store.uiPreferences().agentModels?.[tool], adapter.descriptor.label, same)
    const lastUsed = !difficulty && !asked.model && !!model
    const checked = await this.choices.agentChoiceError(
      tool, model, asked.effort ?? (model ? effort : undefined), model,
      difficulty ? startTexts.startSettingRemedy(difficulty) : lastUsed ? startTexts.startLastUsedRemedy : undefined,
      Math.max(0, START_AGENT_MODEL_CHECK_MS - (Date.now() - listAsked)),
    )
    if (checked.error) {
      const theirs = difficulty && (checked.on === 'model' || !asked.effort)
      if (theirs) return { error: startTexts.startSettingRefused(checked.error, difficulty) }
      if (lastUsed && (checked.on === 'model' || !asked.effort)) return { error: startTexts.startLastUsedRefused(checked.error, checked.on) }
      const otherTool = checked.on === 'model' && !asked.tool && !difficulty
      const others = [...this.host.adapters.keys()].filter((t) => t !== tool)
      return { error: otherTool ? startTexts.startOtherTool(checked.error, others, caller.assistant) : checked.error }
    }
    const found = await this.own().toolRegistry.detect(adapter)
    if (!canStart(found)) return { error: startTexts.startCannotTake(adapter.descriptor.label, found.detail) }
    const given = givenAgentName(asked.name)
    const basis = given ?? distinguishingText(asked.task, caller.siblings)

    let child: SessionInfo
    let setupProblems: string[] = []
    let forkNote: string | undefined
    let seatNote: string | undefined
    let name: string | undefined
    try {
      const branched = await seat.branch?.(basis)
      if (branched && 'error' in branched) return branched
      const { session, note: said } = await seat.ready(branched?.branch)
      seatNote = said
      name = given ?? (session.worktree ? undefined : agentName(basis))
      child = await this.own().starts.createSession({
        ...session,
        tool,
        onSetupProblems: (problems) => (setupProblems = problems),
        onWorktreeBase: (where) => (forkNote = where),
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(asked.lsp !== undefined ? { lsp: asked.lsp } : {}),
      })
    } catch (e) {
      await seat.undo?.()
      return { error: startTexts.couldNotStart(startFailedOf(e)) }
    }
    if (name) this.own().sessionSettings.rename(child.id, name)
    if (setupProblems.length) this.modules().mail.view.notice(child.id, startTexts.worktreeSetup(setupProblems))
    const notes = [note, fellBack, checked.unchecked, forkNote, seatNote].filter(Boolean).join('; ')
    return { child: this.host.meta.get(child.id) ?? child, ...(notes ? { note: notes } : {}) }
  }

  async choiceError(tool: string, model: string | undefined, effort: string | undefined, onModel: string | undefined): Promise<string | null> {
    return (await this.choices.agentChoiceError(tool, model, effort, onModel)).error
  }
}

function scratchSeat(by: Pick<NewSession, 'askedBy' | 'startTexts'>): AgentSeat {
  let folder: string | null = null
  return {
    ready: async () => ({ session: { ...by, projectId: null, cwd: (folder = newAssistantAgentFolder()) } }),
    undo: async () => folder && realOs().files.promises.rm(folder, { recursive: true, force: true }).catch(() => {}),
  }
}
