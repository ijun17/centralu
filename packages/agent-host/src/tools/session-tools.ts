import type { UiPreferenceStore } from '../preferences/port.js'
import type { AgentTools, AppsPort, LevelsAllowed, SessionCore, SessionsPort } from '../sessions/port.js'
import { isAssistantKind, type MachineInfo, type SessionInfo } from '@cc/protocol'
import type { CentraluTools, SessionToolCalls } from '../adapters/contract.js'
import type { RoleName, Standing } from '../adapters/contract/tool-contract.js'
import type { MailPort, MailSessionsView, SessionMail } from '../mail/port.js'
import type { GuideSeats } from './app-guide.js'
import type { SessionCards } from '../sessions/cards/index.js'
import type { ToolContext } from './context.js'
import { sessionRole } from '../adapters/contract/agent-text.js'
import { roleOf } from './roles.js'
import { residentCost } from './tool-cost.js'
import { runTool, servedTools } from './runner.js'

/**
 * What a session's tools reach of the host besides the ports, each read when used, never kept: who a session is, the
 * person's level setting, its cards and notices, and the Assistant's centralu commands.
 */
export type SessionToolsHost = Pick<SessionCore, 'meta'> & Pick<UiPreferenceStore, 'uiPreferences'> & Pick<MailSessionsView, 'notice'> & {
  readonly levelsAllowed: LevelsAllowed
  readonly hostCards: Pick<SessionCards['hostCards'], 'watchRaised'>
  /** The mail port the `mail` tool calls; null in a manager that has no mailbox */
  mailPort: () => MailPort | null
  readonly mail: Pick<SessionMail, 'bodyRefusal'>
  readonly machines: Pick<ToolContext['machines'], 'osOf'>
  machineList(): MachineInfo[]
  readonly usage: ToolContext['usage']
  readonly appsModule: ToolContext['appsModule'] & { readonly upkeep: ToolContext['appUpkeep'] }
  readonly updates: { readonly asked: ToolContext['updates'] }
  readonly proposals: ToolContext['proposals']
  readonly handoffs: ToolContext['handoff']
  readonly projectCreation: ToolContext['projects']
  readonly trust: ToolContext['trust']
  readonly preferences: { readonly flow: ToolContext['preferences'] }
  readonly archiveCommands: ToolContext['archive']
  readonly housekeeping: ToolContext['housekeeping']
  /** The Assistant's centralu commands (sessions/assistant/assistant-seat.ts) */
  centraluToolsFor: (sessionId: string) => CentraluTools
}

/**
 * The tools a session is served and what its calls run with (design §10): its role in the role table (roles.ts), the
 * ports, and the Assistant's commands. Every session has a role; the Assistant's is its own, every other session's is `session`.
 */
export class SessionTools implements AgentTools {
  constructor(
    private readonly host: SessionToolsHost,
    private readonly ports: { sessions: SessionsPort; apps: AppsPort },
  ) {}

  roleOf(sessionId: string): RoleName | null {
    const m = this.host.meta.get(sessionId)
    return m ? roleOf(isAssistantKind(m.kind)) : null
  }

  roleOfRow(m: Pick<SessionInfo, 'kind'>): RoleName {
    return roleOf(isAssistantKind(m.kind))
  }

  directs(sessionId: string): boolean {
    return this.roleOf(sessionId) === 'assistant'
  }

  /** A session's tools as an adapter serves them: its role, and the one door its calls go through, read at each call */
  calls(m: Pick<SessionInfo, 'id' | 'kind'> & Partial<Pick<SessionInfo, 'level' | 'appId' | 'askedBy'>>): SessionToolCalls {
    const role = this.roleOfRow(m)
    const standing = this.standingOf(m)
    return {
      role,
      served: () => servedTools(role, standing),
      run: async (name, input, call) => {
        const ctx = this.context(m.id, call)
        return ctx ? runTool(ctx, name, input) : { text: 'This session is gone.', isError: true }
      },
    }
  }

  roleText(m: Pick<SessionInfo, 'kind'>, parts: { skills: () => readonly { name: string; content: string }[]; past: string }): string | undefined {
    return sessionRole(m, parts)
  }

  prefixHash(sessionId: string): string | null {
    const role = this.roleOf(sessionId)
    return role ? residentCost(role).prefixHash : null
  }

  /**
   * Where a session stands, as its sessions tool's description says it: its level, read when its tools are made, and the
   * levels the person allows now (a later change is said by a refusal, as the description is not made again)
   */
  standingOf(m: Partial<Pick<SessionInfo, 'level' | 'appId' | 'askedBy'>>): Standing {
    return { level: m.level ?? null, levels: this.host.levelsAllowed(this.host.uiPreferences()), byApp: !!m.appId && !m.askedBy }
  }

  /** What one call of a tool by this session runs with, or null when the session is gone */
  context(sessionId: string, call: { signal?: AbortSignal; callId?: string; waitMs?: number } = {}): ToolContext | null {
    const role = this.roleOf(sessionId)
    if (!role) return null
    const cards = { raised: (fn: () => void) => this.host.hostCards.watchRaised(sessionId, fn), notice: (text: string) => this.host.notice(sessionId, text) }
    const me = { id: sessionId, projectId: this.host.meta.get(sessionId)?.projectId ?? null }
    return { sessionId, role, me, mail: this.host.mailPort(), bodyRefusal: this.host.mail.bodyRefusal, machines: { list: () => this.host.machineList(), osOf: this.host.machines.osOf }, usage: this.host.usage, appsModule: this.host.appsModule, updates: this.host.updates.asked, proposals: this.host.proposals, handoff: this.host.handoffs, projects: this.host.projectCreation, trust: this.host.trust, preferences: this.host.preferences.flow, appUpkeep: this.host.appsModule.upkeep, archive: this.host.archiveCommands, housekeeping: this.host.housekeeping, ...this.ports, ops: this.host.centraluToolsFor(sessionId), guide: guideSeats, cards, ...call }
  }
}

/** The tools each role is served, as the app guide lists them */
const guideSeats = (): GuideSeats => {
  const of = (role: RoleName) => servedTools(role).map((t) => ({ name: t.name, description: t.description }))
  return { assistant: of('assistant'), session: of('session') }
}
