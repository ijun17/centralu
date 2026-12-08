import type { SessionCore } from '../session-core.js'
import type { LaunchDemands, SessionInfo, ToolName } from '@cc/protocol'
import type { ToolRegistry } from '../tool-registry.js'
import type { SessionAppsHub, HostApps } from '../../apps/port.js'
import { ASSISTANT_DEMANDS, isAssistantKind, ASSISTANT_KIND } from '@cc/protocol'
import { rpcError } from '../../kernel/rpc-error.js'
import { BRIDGE_ANSWER_MS, type CentraluTools } from '../../adapters/contract.js'
import { assistantHome } from '../../data-dir.js'
import { AssistantProposals, type ProposalOutcome } from './assistant-proposals.js'
import type { RestartHost } from '../restart-policy.js'
import type { SessionStartsHost, SessionStarts } from '../session-start.js'
import { unfitError } from '../tool-fit.js'
import { centraluToolsFor, seatTarget, type AssistantSeatHost, type SeatTarget } from './assistant-seat.js'
import type { SessionSettings } from '../session-settings.js'

/**
 * What the Assistant's slot reaches of the session manager (#1143), typed as the manager declares each member. The
 * manager builds it with getters for its fields (`SessionManager.parts`), so each is read when used, never kept.
 */
export type AssistantSlotHost = Pick<SessionCore, 'meta' | 'store' | 'emit'> &
  Pick<ToolRegistry, 'firstTool'> &
  Pick<SessionStarts, 'createSession'> &
  Pick<SessionSettings, 'rename'> &
  { readonly appsHub: SessionAppsHub | null } &
  { readonly appsModule: Pick<HostApps, 'proposedMcpServerNameError'> } &
  Pick<RestartHost, 'restartSession'> &
  Pick<SessionStartsHost, 'tools'> & {
    /** Why a tool cannot run a session that demands this, or null (`ToolRegistry.refusal`) */
    refusal: (tool: ToolName, demands: LaunchDemands) => string | null
    /** The role is the Assistant made now's: unsettled mail sent to the role follows it (mailbox §7.7, D15). Never throws */
    roleMoved?: (toSessionId: string) => void
    /** What the Centralu tools reach of the manager (`AssistantSeatHost`), made once and read when a tool runs */
    seat: () => AssistantSeatHost
  }

/**
 * The app's one Assistant: made on its first question, with the tool chosen for it before it exists; the MCP-server and skill
 * proposals it makes and the person answers; and the bridge's door to its tools (the Codex path). What it reaches of the
 * manager is `AssistantSlotHost`.
 */
export class AssistantSlot {
  /** The Assistant's MCP-server and skill proposals and its approved skills (#71, M4 A-7) */
  readonly proposals: AssistantProposals

  constructor(private readonly host: AssistantSlotHost) {
    this.proposals = new AssistantProposals(
      host.store.settings,
      () => this.host.appsHub?.rt,
      host.appsModule.proposedMcpServerNameError,
      // The manager wraps its `emit` after its modules are made; the callback looks it up when a list changes, not now
      () => this.host.emit({ type: 'assistant_proposals_changed' }),
    )
  }

  /** MCP server proposals waiting on the person's approval */
  mcpProposals(): ReturnType<AssistantProposals['mcpProposals']> {
    return this.proposals.mcpProposals()
  }

  /** Skill proposals waiting on the person's approval (#71) */
  skillProposals(): ReturnType<AssistantProposals['skillProposals']> {
    return this.proposals.skillProposals()
  }

  /** Skills that have been approved and loaded into the Assistant's role prompt (#71) */
  assistantSkills(): ReturnType<AssistantProposals['assistantSkills']> {
    return this.proposals.assistantSkills()
  }

  /** The person's answer to a skill proposal (#71) — if approved, it is saved and the Assistant is
   * restarted */
  async resolveSkillProposal(name: string, approve: boolean): Promise<{ ok: boolean; error?: string }> {
    return this.afterProposal(this.proposals.resolveSkillProposal(name, approve))
  }

  /** Deletes a skill — the Assistant is restarted so the deleted skill leaves its prompt */
  async deleteAssistantSkill(name: string): Promise<{ ok: boolean; error?: string }> {
    return this.afterProposal(this.proposals.deleteAssistantSkill(name))
  }

  /** Restarts the Assistant if it is alive — the shared path for reflecting a skill or MCP change
   * immediately */
  private async restartAssistant(): Promise<void> {
    const orch = [...this.host.meta.values()].find((m) => isAssistantKind(m.kind))
    if (orch) await this.host.restartSession(orch.id, 'instructions').catch(() => {})
  }

  /** The person's answer to an MCP server proposal — if approved, it becomes a user-folder app the Assistant's
   * `app` tool reaches on its next call (AssistantProposals.resolveMcpProposal) */
  async resolveMcpProposal(name: string, approve: boolean): Promise<{ ok: boolean; error?: string }> {
    return this.afterProposal(this.proposals.resolveMcpProposal(name, approve))
  }

  /** Restarts the Assistant when a proposal answer asks for it — the change is already saved by then */
  private async afterProposal({ restart, ...result }: ProposalOutcome): Promise<{ ok: boolean; error?: string }> {
    if (restart) await this.restartAssistant()
    return result
  }

  /** The session the Assistant `assistantId` acts on, or why not (`seatTarget`) */
  target(assistantId: string, id: string): SeatTarget {
    return seatTarget(this.host.seat(), assistantId, id)
  }

  /** The tools given to an Assistant (FR-11), built over the manager (`assistant-seat.ts`) */
  centraluToolsFor(sessionId: string): CentraluTools {
    return centraluToolsFor(this.host.seat(), sessionId)
  }

  /**
   * A tool call through the bridge (Codex, the ACP tools): the session the bridge's token was issued for, through the same door
   * as an in-process call, so its role decides what runs. The bridge cuts a call it waits on too long, so an app's call answers
   * within the bound (#2231)
   */
  async runCentraluTool(sessionId: string, name: string, args: Record<string, unknown>) {
    const m = this.host.meta.get(sessionId)
    if (!m) throw rpcError('This session is not here')
    return this.host.tools.calls(m).run(name, args, { waitMs: BRIDGE_ANSWER_MS })
  }

  /**
   * Returns it if it exists, and **never creates one** if it does not (#63): opening the Assistant screen is not creating the
   * process, which happens inside assistant() when the first question is sent. Creating it before that would spin up a tool
   * process for someone who never asked for it.
   */
  assistantPeek(): SessionInfo | null {
    const known = this.host.store.sessions.assistantId()
    return known ? (this.host.meta.get(known) ?? null) : null
  }

  /**
   * The tool the Assistant runs on (#63, the card choice on the onboarding screen). **Only for before a session exists:** the
   * choice is made some time before the first question creates it, so it is recorded in app_settings, a property of the install
   * itself. Once it is created, switching agents in the session's own settings takes over and this value is never read again.
   */
  configureAssistant(tool: ToolName): void {
    // Refused as its launch would be (#1562): a choice saved here is the Assistant every window opens
    const refused = this.host.refusal(tool, ASSISTANT_DEMANDS)
    if (refused) throw unfitError(refused)
    this.host.store.settings.setAssistantTool(tool)
  }

  /** The Assistant being created (#839): a second ask while it is made waits on this one, never makes another */
  private assistantCreating: Promise<SessionInfo> | null = null

  /**
   * The app's one and only assistant. Created on the spot if none exists. **Only comes into existence when called:** creating
   * it when the app is turned on would leave a session nobody uses holding a tool process. Returned as-is even if its process
   * is dead: bringing it back is send()'s job (FR-10), and reviving it here would start a tool process just from drawing the
   * sidebar.
   */
  async assistant(): Promise<SessionInfo> {
    const known = this.host.store.sessions.assistantId()
    if (known) {
      const m = this.host.meta.get(known)
      if (m) return m
      // The id remains but the session is gone — the marker alone is cleared, and a new one is created
    }
    if (this.assistantCreating) return this.assistantCreating
    const creating = this.createAssistant().then((made) => {
      // The one before it is gone, in the trash or for good: what was sent to the role and is not settled goes to this one, delivered afresh (#1683)
      try {
        this.host.roleMoved?.(made.id)
      } catch (e) {
        console.error(`[mail] the Assistant's mail could not follow its role: ${e instanceof Error ? e.message : String(e)}`)
      }
      return made
    }).finally(() => {
      if (this.assistantCreating === creating) this.assistantCreating = null
    })
    this.assistantCreating = creating
    return creating
  }

  /**
   * #2133: the role's session a build before the rename made is named "Orchestrator". It takes the new name once, at the host's start, so the
   * screen shows the role's name and mail to `orchestrator` is not delivered to it by name (the old address has no alias). Any other name
   * stays; a person who chose "Orchestrator" themselves cannot be told apart and is renamed too. A session name is free text to every build, so the previous release reads the new one
   */
  renameFromOldName(): void {
    const id = this.host.store.sessions.assistantId()
    const m = id ? this.host.meta.get(id) : undefined
    if (m?.name === 'Orchestrator') this.host.rename(m.id, 'Assistant')
  }

  private async createAssistant(): Promise<SessionInfo> {

    /*
     * The tool follows the choice made on the onboarding screen (configureAssistant): hardcoding 'claude' let someone with only
     * Codex installed pass onboarding ("Codex is ready") and still be unable to open the Assistant (#63).
     */
    const configured = this.host.store.settings.assistantTool()
    const info = await this.host.createSession({
      projectId: null,
      // The marker is born together with the session — stamping it separately would leave a window with no
      // marker at all
      kind: ASSISTANT_KIND,
      cwd: assistantHome(),
      tool: this.host.firstTool(configured),
      permissionPreset: 'ask',
    })
    // Kept as a name the person set, so the auto-name (FR-18) never overwrites it with the first prompt
    this.host.rename(info.id, 'Assistant')
    return this.host.meta.get(info.id)!
  }
}
