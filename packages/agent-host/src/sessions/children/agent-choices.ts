import { randomUUID } from 'node:crypto'
import { listedModel, type AgentDifficulty, type ModelOption } from '@cc/protocol'
import { gitSummary } from '../../dev-services/git.js'
import { gitValidBranchName } from '../../dev-services/git-worktree.js'
import type { SessionCore } from '../session-core.js'
import type { StartTexts } from '../start-facts.js'
import type { ToolQueries } from '../tool-queries.js'
import { agentBranch, type SameModel } from '../start-agent.js'
import { START_AGENT_MODEL_CHECK_MS } from '../start-agent-terms.js'
import type { SessionsModules } from '../other-modules.js'

/**
 * start_agent's arguments (#561): the task; the tool, model and effort when the caller picks them; a new worktree (part 2);
 * and code intelligence (#686), off for a child unless `lsp` is true
 */
export type StartAgentOpts = {
  task: string
  tool?: string
  model?: string
  effort?: string
  /** #729: without `model`, the person's model for this tool and difficulty (prefs.agentModels) */
  difficulty?: AgentDifficulty
  worktree?: boolean
  branch?: string
  lsp?: boolean
  /** A short name for the new session (#861), shown in the sidebar; a new worktree's branch is made from it */
  name?: string
  /** Another project of this computer to start it in: the Assistant's only (the role table) */
  project?: { id: string }
}

/** What the choices read of the sessions */
export type AgentChoicesHost = Pick<SessionCore, 'adapters'> &
  Pick<ToolQueries, 'modelsWithin'> &
  { readonly startTexts: StartTexts }

/**
 * What a started agent is made with, checked before it starts (#561, #660): the worktree branch it gets, and a model
 * or effort the caller named, against what its tool offers. What it
 * reaches of the sessions is `AgentChoicesHost`.
 */
export class AgentChoices {
  constructor(
    private readonly host: AgentChoicesHost,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
  ) {}

  /**
   * The branch a child's new worktree goes on (#561 part 2): the one asked for, checked by git's own rule, or one
   * named from the job (`agentBranch`). Refused before the card when the project is no git repository, so the person
   * is never asked about a worktree that cannot be made.
   */
  async agentWorktreeBranch(project: { id: string; path: string }, opts: StartAgentOpts, basis = opts.task): Promise<{ branch: string } | { error: string }> {
    const summary = await gitSummary(this.modules().projects.files.workspace(project.id, project.path).git)
    if (!summary.isRepo) return { error: this.host.startTexts.notGitRepo }
    const asked = opts.branch?.trim()
    if (asked) return (await gitValidBranchName(asked)) ? { branch: asked } : { error: this.host.startTexts.badBranch(asked) }
    return { branch: agentBranch(basis, randomUUID()) }
  }

  /**
   * Whether two names are one model by the tool's list (#2265): an alias (`opus`) and the id it resolves to now
   * (`claude-opus-5-5`, `ModelOption.resolved`) are. Undefined when the tool lists no models in the check's bound: the
   * caller then compares ids ignoring case
   */
  async sameModel(tool: string): Promise<SameModel | undefined> {
    const got = this.host.adapters.get(tool)?.listModels ? await this.host.modelsWithin(tool, START_AGENT_MODEL_CHECK_MS) : null
    const models = got?.models ?? []
    if (!models.length) return undefined
    const key = (name: string) => {
      const m = listedModel(models, name) ?? models.find((x) => x.id.toLowerCase() === name.toLowerCase())
      return (m?.resolved ?? m?.id ?? name).toLowerCase()
    }
    return (a, b) => key(a) === key(b)
  }

  /**
   * A model or effort the caller named that the tool does not offer, as a refusal listing what it does (#561), so a
   * wrong name costs one call rather than a child whose first turn fails. Lenient where the list is: a name the
   * list's ids or labels contain (an alias such as "sonnet") passes, and a tool that cannot list its models passes all.
   */
  async agentChoiceError(
    tool: string,
    askedModel: string | undefined,
    askedEffort: string | undefined,
    model: string | undefined,
    /** What to do if the first turn fails on a name that could not be checked; the caller's own names can be left out */
    remedy = this.host.startTexts.startWithoutIt,
    /** How long to wait for a list not yet read: what is left of the call's one bound (#660) */
    within = START_AGENT_MODEL_CHECK_MS,
  ): Promise<{ error: string | null; on?: 'model' | 'effort'; unchecked?: string }> {
    if (!askedModel && !askedEffort) return { error: null }
    /*
     * **A bounded wait on a cached list (#660).** The check helps a caller that misspelled a model; it must never
     * hold the call, so with no list in time the child starts on the name as given, and the answer says it was not
     * checked. A tool that cannot list its models passes silently, as it always did.
     */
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
    let got = await this.host.modelsWithin(tool, within)
    if (!got) return notChecked('late')
    if (got.models.length === 0) return notChecked('empty')
    let wrong = mismatch(got.models)
    if (wrong && got.cached) {
      // The CLI may have been updated since the list was read: a refusal waits on a fresh one
      got = await this.host.modelsWithin(tool, START_AGENT_MODEL_CHECK_MS, true)
      if (!got) return notChecked('stale')
      if (got.models.length === 0) return notChecked('empty')
      wrong = mismatch(got.models)
    }
    return wrong ?? { error: null }
  }
}
