import { isAssistantKind, type SessionInfo } from '@cc/protocol'
import type { CentraluTools, SessionToolCalls } from '../adapters/contract.js'
import type { RoleName, Standing } from '../apps/contract.js'
import type { MailPort } from '../mail/port.js'
import type { GuideSeats } from './app-guide.js'
import { buildingText } from './app-builder.js'
import type { AppSessions } from '../sessions/app-sessions.js'
import type { DelegationHost } from '../sessions/delegation-host.js'
import type { HostCards } from '../sessions/host-cards.js'
import type { AgentTools, AppsPort, SessionsPort } from '../sessions/ports.js'
import { levelsAllowed } from '../sessions/levels.js'
import type { ToolContext } from './context.js'
import { sessionRole } from './agent-text.js'
import { roleOf } from './roles.js'
import { residentCost } from './tool-cost.js'
import { runTool, servedTools } from './runner.js'

/**
 * What a session's tools reach of the host besides the ports, each read when used, never kept: who a session is, the
 * person's level setting, its cards and notices, the app it builds, and the Assistant's centralu commands.
 */
export type SessionToolsHost = Pick<DelegationHost, 'meta' | 'uiPreferences' | 'notice' | 'cwdFor'> & {
  readonly hostCards: Pick<HostCards, 'watchRaised'>
  readonly appSessions: Pick<AppSessions, 'buildingAppOf'>
  /** The mail port the `mail` tool calls; null in a manager that has no mailbox */
  mailPort: () => MailPort | null
  /** The Assistant's centralu commands (sessions/assistant-seat.ts) */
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
    return {
      role: this.roleOfRow(m),
      standing: this.standingOf(m),
      run: async (name, input, call) => {
        const ctx = this.context(m.id, call)
        return ctx ? runTool(ctx, name, input) : { text: 'This session is gone.', isError: true }
      },
    }
  }

  roleText(m: Pick<SessionInfo, 'kind'>, parts: { skills: () => readonly { name: string; content: string }[]; past: string; instructions: () => string }): string | undefined {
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
    return { level: m.level ?? null, levels: levelsAllowed(this.host.uiPreferences()), byApp: !!m.appId && !m.askedBy }
  }

  /** What one call of a tool by this session runs with, or null when the session is gone */
  context(sessionId: string, call: { signal?: AbortSignal; callId?: string; waitMs?: number } = {}): ToolContext | null {
    const role = this.roleOf(sessionId)
    if (!role) return null
    const cards = { raised: (fn: () => void) => this.host.hostCards.watchRaised(sessionId, fn), notice: (text: string) => this.host.notice(sessionId, text) }
    const building = () => {
      const m = this.host.meta.get(sessionId)
      const app = m && this.host.appSessions.buildingAppOf(m)
      return m && app ? buildingText(app, this.host.cwdFor(m)) : null
    }
    const me = { id: sessionId, projectId: this.host.meta.get(sessionId)?.projectId ?? null }
    return { sessionId, role, me, mail: this.host.mailPort(), ...this.ports, ops: this.host.centraluToolsFor(sessionId), guide: guideSeats, building, cards, ...call }
  }
}

/** The tools each role is served, as the app guide lists them */
const guideSeats = (): GuideSeats => {
  const of = (role: RoleName) => servedTools(role).map((t) => ({ name: t.name, description: t.description }))
  return { assistant: of('assistant'), session: of('session') }
}
