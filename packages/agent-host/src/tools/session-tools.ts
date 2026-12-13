import type { UiPreferenceStore } from '../preferences/port.js'
import type { AgentTools, AppsPort, LevelsAllowed, SessionCore, SessionsPort } from '../sessions/port.js'
import { isAssistantKind, type MachineInfo, type SessionInfo } from '@cc/protocol'
import type { SessionToolCalls } from '../adapters/contract.js'
import type { RoleName, Standing } from '../adapters/contract/tool-contract.js'
import type { MailSessionsView, SessionMail } from '../mail/port.js'
import type { GuideSeats } from './app-guide.js'
import type { SessionCards } from '../sessions/cards/index.js'
import type { ToolContext } from './context.js'
import { sessionRole } from '../adapters/contract/agent-text.js'
import { changeRefusalIn, roleOf } from './roles.js'
import { residentCost } from './tool-cost.js'
import { runTool, servedTools } from './runner.js'

export type SessionToolsHost = Pick<SessionCore, 'meta'> & {
  readonly levelsAllowed: LevelsAllowed
  readonly hostCards: Pick<SessionCards['hostCards'], 'watchRaised'>
  machineList(): MachineInfo[]
  readonly proposals: ToolContext['proposals']
  readonly handoffs: ToolContext['handoff']
  readonly archiveCommands: ToolContext['archive']
  readonly housekeeping: ToolContext['housekeeping']
}

type ToolsRow = Pick<SessionInfo, 'id' | 'kind'> & Partial<Pick<SessionInfo, 'level' | 'appId' | 'askedBy'>>

export type ToolModules = {
  readonly mail: Pick<SessionMail, 'bodyRefusal'> & { readonly view: Pick<MailSessionsView, 'notice' | 'hooks'> }
  readonly machines: Pick<ToolContext['machines'], 'osOf'> & { readonly flow: ToolContext['machineFlow'] }
  readonly usage: ToolContext['usage']
  readonly apps: ToolContext['appsModule'] & { readonly upkeep: ToolContext['appUpkeep'] }
  readonly updates: { readonly asked: ToolContext['updates'] }
  readonly projects: { readonly creation: ToolContext['projects']; readonly trust: ToolContext['trust'] }
  readonly preferences: { readonly flow: ToolContext['preferences']; readonly store: Pick<UiPreferenceStore, 'uiPreferences'> }
}

export class SessionTools implements AgentTools {
  constructor(
    private readonly host: SessionToolsHost,
    private readonly ports: { sessions: SessionsPort; apps: AppsPort },
    private readonly modules: () => ToolModules,
  ) {}

  private readonly unstored = new Map<string, ToolsRow>()

  starting(m: ToolsRow): () => void {
    this.unstored.set(m.id, m)
    return () => {
      if (this.unstored.get(m.id) === m) this.unstored.delete(m.id)
    }
  }

  changeRefused(callerId: string, targetId: string): boolean {
    return changeRefusalIn(this.ports.sessions.directory, callerId, targetId) !== null
  }

  rowOf(sessionId: string): ToolsRow | null {
    return this.host.meta.get(sessionId) ?? this.unstored.get(sessionId) ?? null
  }

  roleOf(sessionId: string): RoleName | null {
    const m = this.rowOf(sessionId)
    return m ? roleOf(isAssistantKind(m.kind)) : null
  }

  roleOfRow(m: Pick<SessionInfo, 'kind'>): RoleName {
    return roleOf(isAssistantKind(m.kind))
  }

  directs(sessionId: string): boolean {
    return this.roleOf(sessionId) === 'assistant'
  }

  calls(m: ToolsRow): SessionToolCalls {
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

  standingOf(m: Partial<Pick<SessionInfo, 'level' | 'appId' | 'askedBy'>>): Standing {
    return { level: m.level ?? null, levels: this.host.levelsAllowed(this.modules().preferences.store.uiPreferences()), byApp: !!m.appId && !m.askedBy }
  }

  context(sessionId: string, call: { signal?: AbortSignal; callId?: string; waitMs?: number } = {}): ToolContext | null {
    const role = this.roleOf(sessionId)
    if (!role) return null
    const m = this.modules()
    const cards = { raised: (fn: () => void) => this.host.hostCards.watchRaised(sessionId, fn), notice: (text: string) => m.mail.view.notice(sessionId, text) }
    const me = { id: sessionId, projectId: this.host.meta.get(sessionId)?.projectId ?? null }
    return { sessionId, role, me, mail: m.mail.view.hooks.peek()?.mail ?? null, bodyRefusal: m.mail.bodyRefusal, machines: { list: () => this.host.machineList(), osOf: m.machines.osOf }, machineFlow: m.machines.flow, usage: m.usage, appsModule: m.apps, updates: m.updates.asked, proposals: this.host.proposals, handoff: this.host.handoffs, projects: m.projects.creation, trust: m.projects.trust, preferences: m.preferences.flow, appUpkeep: m.apps.upkeep, archive: this.host.archiveCommands, housekeeping: this.host.housekeeping, ...this.ports, guide: guideSeats, cards, ...call }
  }
}

const guideSeats = (): GuideSeats => {
  const of = (role: RoleName) => servedTools(role).map((t) => ({ name: t.name, description: t.description }))
  return { assistant: of('assistant'), session: of('session') }
}
