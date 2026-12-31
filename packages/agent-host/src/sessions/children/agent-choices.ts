import { randomUUID } from 'node:crypto'
import { listedModel, type AgentDifficulty, type ModelOption } from '@cc/protocol'
import { gitSummary } from '../../dev-services/git.js'
import { gitValidBranchName } from '../../dev-services/git-worktree.js'
import type { AskedStart } from '../ports.js'
import type { SessionCore } from '../session-core.js'
import type { StartTexts } from '../start-facts.js'
import type { ToolQueries } from '../tool-queries.js'
import { agentBranch } from '../start-agent.js'
import { START_AGENT_MODEL_CHECK_MS } from '../start-agent-terms.js'
import type { SessionsModules } from '../other-modules.js'

export type StartAgentOpts = {
  task: string
  tool?: string
  model?: string
  effort?: string
  difficulty?: AgentDifficulty
  worktree?: boolean
  branch?: string
  lsp?: boolean
  name?: string
  project?: { id: string }
} & AskedStart

export type AgentChoicesHost = Pick<SessionCore, 'adapters'> & { readonly startTexts: StartTexts }

export type AgentChoicesOwn = {
  readonly toolQueries: Pick<ToolQueries, 'modelsWithin'>
}

export class AgentChoices {
  constructor(
    private readonly host: AgentChoicesHost,
    private readonly own: () => AgentChoicesOwn,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
  ) {}

  async agentWorktreeBranch(askedBy: string, project: { id: string; path: string }, opts: StartAgentOpts, basis: string): Promise<{ branch: string } | { error: string }> {
    const git = this.modules().projects.files.gitFor(project.id, 'checking out a worktree', { folder: project.path, askedBy })
    if (!(await gitSummary(git)).isRepo) return { error: this.host.startTexts.notGitRepo }
    const asked = opts.branch?.trim()
    if (asked) return (await gitValidBranchName(asked)) ? { branch: asked } : { error: this.host.startTexts.badBranch(asked) }
    return { branch: agentBranch(basis, randomUUID()) }
  }

  async agentChoiceError(
    tool: string,
    askedModel: string | undefined,
    askedEffort: string | undefined,
    model: string | undefined,
    remedy = this.host.startTexts.startWithoutIt,
    within = START_AGENT_MODEL_CHECK_MS,
  ): Promise<{ error: string | null; on?: 'model' | 'effort'; unchecked?: string }> {
    if (!askedModel && !askedEffort) return { error: null }
    const adapter = this.host.adapters.get(tool)
    if (!adapter?.listModels) return { error: null }
    const notChecked = (why: 'late' | 'empty' | 'stale') => ({ error: null, unchecked: this.host.startTexts.choiceUnchecked({ tool, model: askedModel, effort: askedEffort, why }, remedy) })
    const mismatch = (models: ModelOption[]): { error: string; on: 'model' | 'effort' } | null => {
      const find = (name: string) => {
        const n = name.toLowerCase()
        return listedModel(models, name) ?? models.find((m) => m.id.toLowerCase() === n) ?? models.find((m) => m.id.toLowerCase().includes(n) || m.label.toLowerCase().includes(n))
      }
      if (askedModel && !find(askedModel)) return { error: this.host.startTexts.noModel(tool, askedModel, models.map((m) => m.id)), on: 'model' }
      if (askedEffort) {
        const m = model ? find(model) : models[0]
        if (m && m.efforts.length > 0 && !m.efforts.includes(askedEffort)) return { error: this.host.startTexts.noEffort(m.id, askedEffort, m.efforts), on: 'effort' }
      }
      return null
    }
    let got = await this.own().toolQueries.modelsWithin(tool, within)
    if (!got) return notChecked('late')
    if (got.models.length === 0) return notChecked('empty')
    let wrong = mismatch(got.models)
    if (wrong && got.cached) {
      got = await this.own().toolQueries.modelsWithin(tool, START_AGENT_MODEL_CHECK_MS, true)
      if (!got) return notChecked('stale')
      if (got.models.length === 0) return notChecked('empty')
      wrong = mismatch(got.models)
    }
    return wrong ?? { error: null }
  }
}
