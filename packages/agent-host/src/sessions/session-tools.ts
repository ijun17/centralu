import { isAssistantKind, sidebarParentOf, type SessionInfo } from '@cc/protocol'
import type { MailPort } from '../mail/port.js'
import type { LinkedSessions, SessionToolCalls } from '../adapters/contract.js'
import { localApps, localSessions, type LocalPortsHost } from './local-ports.js'
import type { AppsPort, SessionsPort } from './ports.js'
import type { RoleName, Standing } from '../apps/contract.js'
import { levelsAllowed } from './levels.js'
import type { DelegationHost } from './delegation-flow.js'
import type { GuideSeats } from './app-guide.js'
import type { AppSessions } from './app-sessions.js'
import type { HostCards } from './host-cards.js'
import { starterOf } from './starter.js'
import { ROLES, roleOf } from '../tools/roles.js'
import type { ToolContext } from '../tools/context.js'
import { runTool, servedTools } from '../tools/runner.js'
import type { SessionDirectory, SessionRow } from '../session-ref.js'
import type { ListedSession, ProjectRow } from '../session-ref.js'
import { labelOf } from './transcript-view.js'

/**
 * What a session's tools reach of the session manager, typed as the manager declares each member. The manager builds it
 * with getters for its fields (`SessionManager.parts`), so each is read when used, never kept.
 */
export type SessionToolsHost = LocalPortsHost &
  Pick<DelegationHost, 'cwdFor' | 'children' | 'uiPreferences'> & {
    readonly appSessions: Pick<AppSessions, 'buildingTextOf'>
    readonly hostCards: Pick<HostCards, 'watchRaised'>
    /** The mail port the `mail` tool calls; null in a manager that has no mailbox */
    mailPort: () => MailPort | null
  }

/**
 * The tools a session is served and what its calls run with: its role in the role table (tools/roles.ts), its operations,
 * and the sessions its names resolve among. Every session has a role; the Assistant's is its own, every other session's
 * is `session`.
 */
export class SessionTools {
  /** The ports the MCP module calls (design §10) */
  readonly sessions: SessionsPort
  readonly apps: AppsPort

  constructor(private readonly host: SessionToolsHost) {
    this.sessions = localSessions(host, this.directory)
    this.apps = localApps(host)
  }

  /** The role of a session here, or null when there is no such session */
  roleOf(sessionId: string): RoleName | null {
    const m = this.host.meta.get(sessionId)
    return m ? roleOf(isAssistantKind(m.kind)) : null
  }

  /** The role of a session row that may not be stored yet */
  roleOfRow(m: Pick<SessionInfo, 'kind'>): RoleName {
    return roleOf(isAssistantKind(m.kind))
  }

  /** Whether a session directs others, for provenance (#90): the Assistant does */
  directs(sessionId: string): boolean {
    return this.roleOf(sessionId) === 'assistant'
  }

  /**
   * Whether `readerId` reads `targetId` by its role's rule: what a stop notice may quote of a stopped session to it and what a read report shows
   * of a last response (security-boundaries/inter-agent-content.md): nothing it could not read anyway
   */
  reads(readerId: string, targetId: string): boolean {
    const role = this.roleOf(readerId)
    const target = this.row(targetId)
    return !!role && !!target && readerId !== targetId && ROLES[role].reads(this.seat(readerId), target)
  }

  private seat(sessionId: string) {
    return { id: sessionId, projectId: this.host.meta.get(sessionId)?.projectId ?? null }
  }

  /** A session as the role table judges it: live here, archived here, or on a linked machine */
  private row(id: string): SessionRow | null {
    const live = this.host.meta.get(id)
    if (live) return this.liveRow(live)
    const archived = this.host.store.trash.trashedSession(id)
    if (archived) return { ...this.liveRow(archived.session), project: archived.record.projectId, archived: true }
    return this.host.linkedReader?.machineOf(id) ? { id, name: id, project: null, state: 'idle', machine: this.host.linkedReader?.machineOf(id) ?? null, isAssistant: false, startedBy: null } : null
  }

  private liveRow(s: SessionInfo): SessionRow {
    return { id: s.id, name: labelOf(this.host.store.messages, s), project: s.projectId, state: s.state, isAssistant: isAssistantKind(s.kind), startedBy: starterOf(this.host.store.settings, s), ...(s.starred ? { starred: true } : {}) }
  }

  /** Where names and ids resolve: this host's sessions, its archive, the linked machines' mirror and the handoff record */
  readonly directory: SessionDirectory = {
    here: () => [...this.host.meta.values()].map((s) => this.liveRow(s)),
    archived: (prefix) =>
      this.host.store.trash
        .listTrash()
        .filter((t) => t.id.toLowerCase().startsWith(prefix))
        .flatMap((t) => {
          const r = this.row(t.id)
          return r ? [r] : []
        }),
    remote: () => this.host.linkedReader?.mirrored() ?? [],
    heir: (id) => {
      const heirs = this.host.store.handoffs.handoffHeirs(id).filter((h) => !h.trashed && this.host.meta.has(h.sessionId))
      return heirs[0]?.sessionId ?? null
    },
    sidebar: async () => {
      const linked = await this.host.linkedReader?.projects()
      const projects: ProjectRow[] = [
        ...this.host.store.projects.listProjects().map((p) => ({ id: p.id, name: p.name, machine: null, machineId: null, trusted: p.trusted })),
        ...(linked?.projects ?? []).map((p) => ({ id: p.id, name: p.name, machine: p.machine, machineId: p.machineId, trusted: p.trusted ?? null, ...(p.away ? { away: p.away } : {}) })),
      ]
      const live = [...this.host.meta.values()]
      // The window's tree, among the sessions of the same project
      const inProjectOf = (s: SessionInfo) => (id: string) => this.host.meta.get(id)?.projectId === s.projectId
      const sessions: ListedSession[] = [
        ...live.map((s) => ({ ...this.liveRow(s), parent: sidebarParentOf(s, inProjectOf(s)), lastActive: this.lastActive(s.id), starred: s.starred === true })),
        ...(this.host.linkedReader?.mirrored() ?? []).map((r) => ({ ...r, parent: r.startedBy, lastActive: 0, starred: false })),
      ]
      return { projects, sessions }
    },
  }

  /** When a session last said or did something, in ms; 0 when it has said nothing */
  private lastActive(sessionId: string): number {
    const ts = this.host.store.messages.loadMessages(sessionId, 1).at(-1)?.ts
    return ts ? new Date(ts).getTime() || 0 : 0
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
      return m ? this.host.appSessions.buildingTextOf(m, this.host.cwdFor(m)) : null
    }
    return { sessionId, role, me: this.seat(sessionId), mail: this.host.mailPort(), sessions: this.sessions, apps: this.apps, ops: this.host.centraluToolsFor(sessionId), guide: guideSeats, building, cards, ...call }
  }
}

export type { LinkedSessions }

/** The tools each role is served, as the app guide lists them */
const guideSeats = (): GuideSeats => {
  const of = (role: RoleName) => servedTools(role).map((t) => ({ name: t.name, description: t.description }))
  return { assistant: of('assistant'), session: of('session') }
}
