import type { SessionProcesses, SessionStarts } from '../port.js'
import type { SessionAppWiring } from '../session-app-wiring.js'
import type { AgentTools } from '../ports.js'
import type { HostValues, SessionCore } from '../session-core.js'
import type { SessionInfo, ToolName } from '@cc/protocol'
import type { ToolRegistry } from '../tool-registry.js'
import { ASSISTANT_DEMANDS, ASSISTANT_KIND, NEW_SESSION_PRESET, errorMessage } from '@cc/protocol'
import { rpcError } from '../../kernel/rpc-error.js'
import { BRIDGE_ANSWER_MS } from '../../adapters/contract.js'
import { assistantHome } from '../../data-dir.js'
import { AssistantProposals, type ProposalOutcome } from './assistant-proposals.js'
import { unfitError } from '../tool-fit.js'
import { seatTarget, type SeatTarget } from './assistant-seat.js'
import type { SessionTexts } from '../session-texts.js'
import type { SessionSettings } from '../session-settings.js'
import type { SessionsModules } from '../other-modules.js'

export type AssistantSlotHost = Pick<SessionCore, 'emit' | 'meta' | 'store'> & Pick<HostValues, 'linkedReader'> & { readonly sessionTexts: SessionTexts }

export type AssistantSlotOwn = {
  readonly apps: Pick<SessionAppWiring, 'appsHub'>
  readonly processes: Pick<SessionProcesses, 'restartSession'>
  readonly sessionSettings: Pick<SessionSettings, 'rename'>
  readonly starts: Pick<SessionStarts, 'createSession'>
  readonly toolRegistry: Pick<ToolRegistry, 'firstTool' | 'refusal'>
  readonly tools: Pick<AgentTools, 'calls'>
}

export class AssistantSlot {
  readonly proposals: AssistantProposals

  constructor(
    private readonly host: AssistantSlotHost,
    private readonly own: () => AssistantSlotOwn,
    private readonly modules: () => Pick<SessionsModules, 'apps' | 'mail' | 'projects'>,
  ) {
    this.proposals = new AssistantProposals(
      host.store.settings,
      () => this.own().apps.appsHub?.rt,
      (...a) => this.modules().apps.proposedMcpServerNameError(...a),
      async (name, fill) => {
        const made = await this.modules().projects.creation.createProject(name, undefined, undefined, fill)
        return { id: made.id, path: made.path }
      },
      () => this.host.emit({ type: 'assistant_proposals_changed' }),
    )
  }

  mcpProposals(): ReturnType<AssistantProposals['mcpProposals']> {
    return this.proposals.mcpProposals()
  }

  skillProposals(): ReturnType<AssistantProposals['skillProposals']> {
    return this.proposals.skillProposals()
  }

  assistantSkills(): ReturnType<AssistantProposals['assistantSkills']> {
    return this.proposals.assistantSkills()
  }

  async resolveSkillProposal(name: string, approve: boolean): Promise<{ ok: boolean; error?: string }> {
    return this.afterProposal(this.proposals.resolveSkillProposal(name, approve))
  }

  async deleteAssistantSkill(name: string): Promise<{ ok: boolean; error?: string }> {
    return this.afterProposal(this.proposals.deleteAssistantSkill(name))
  }

  private async restartAssistant(): Promise<void> {
    const orch = this.assistantPeek()
    if (orch) await this.own().processes.restartSession(orch.id, 'instructions').catch(() => {})
  }

  async resolveMcpProposal(name: string, approve: boolean): Promise<{ ok: boolean; error?: string }> {
    return this.afterProposal(await this.proposals.resolveMcpProposal(name, approve))
  }

  private async afterProposal({ restart, ...result }: ProposalOutcome): Promise<{ ok: boolean; error?: string }> {
    if (restart) await this.restartAssistant()
    return result
  }

  target(assistantId: string, id: string): SeatTarget {
    return seatTarget(this.host, assistantId, id)
  }

  async runCentraluTool(sessionId: string, name: string, args: Record<string, unknown>) {
    const m = this.host.meta.get(sessionId)
    if (!m) throw rpcError('This session is not here')
    return this.own().tools.calls(m).run(name, args, { waitMs: BRIDGE_ANSWER_MS })
  }

  assistantPeek(): SessionInfo | null {
    const known = this.host.store.sessions.assistantId()
    return known ? (this.host.meta.get(known) ?? null) : null
  }

  configureAssistant(tool: ToolName): void {
    const refused = this.own().toolRegistry.refusal(tool, ASSISTANT_DEMANDS)
    if (refused) throw unfitError(refused)
    this.host.store.settings.setAssistantTool(tool)
  }

  private assistantCreating: Promise<SessionInfo> | null = null

  async assistant(): Promise<SessionInfo> {
    const known = this.host.store.sessions.assistantId()
    if (known) {
      const m = this.host.meta.get(known)
      if (m) return m
    }
    if (this.assistantCreating) return this.assistantCreating
    const creating = this.createAssistant().then((made) => {
      this.roleFollows(made.id)
      return made
    }).finally(() => {
      if (this.assistantCreating === creating) this.assistantCreating = null
    })
    this.assistantCreating = creating
    return creating
  }

  roleFollows(assistantId: string): void {
    try {
      this.modules().mail.view.hooks.peek()?.roleMoved?.(assistantId)
    } catch (e) {
      console.error(`[mail] the Assistant's mail could not follow its role: ${errorMessage(e)}`)
    }
  }

  renameFromOldName(): void {
    const id = this.host.store.sessions.assistantId()
    const m = id ? this.host.meta.get(id) : undefined
    if (m?.name === 'Orchestrator') this.own().sessionSettings.rename(m.id, 'Assistant')
  }

  private async createAssistant(): Promise<SessionInfo> {

    const configured = this.host.store.settings.assistantTool()
    const info = await this.own().starts.createSession({
      projectId: null,
      kind: ASSISTANT_KIND,
      cwd: assistantHome(),
      tool: this.own().toolRegistry.firstTool(configured),
      permissionPreset: NEW_SESSION_PRESET,
    })
    this.own().sessionSettings.rename(info.id, 'Assistant')
    return this.host.meta.get(info.id)!
  }
}
