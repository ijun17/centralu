import { isAssistantKind, sidebarParentOf, type SessionInfo } from '@cc/protocol'
import { isAssistantChild } from './assistant-home.js'
import type { MailToolArgs } from '../mail/tool.js'
import type { CentraluTools, LinkedSessions, SessionToolCalls } from '../adapters/contract.js'
import type { RoleName, Standing } from '../apps/contract.js'
import { levelRefusal, levelsAllowed } from './levels.js'
import type { DelegationHost } from './delegation-flow.js'
import type { SessionAppWiring } from './session-app-wiring.js'
import type { SelfCompaction } from './self-compaction.js'
import type { GuideSeats } from './app-guide.js'
import type { AppSessions } from './app-sessions.js'
import { startedByKey, starterOf } from './starter.js'
import { projectNamed } from './project-lookup.js'
import { ROLES, roleOf } from '../tools/roles.js'
import type { ToolContext } from '../tools/context.js'
import { runTool, servedTools } from '../tools/runner.js'
import type { SessionDirectory, SessionRow } from '../tools/session-ref.js'
import type { ListedSession, ProjectRow } from '../tools/session-ref.js'
import { labelOf } from './transcript-view.js'

/**
 * What a session's tools reach of the session manager, typed as the manager declares each member. The manager builds it
 * with getters for its fields (`SessionManager.parts`), so each is read when used, never kept.
 */
export type SessionToolsHost = Pick<DelegationHost, 'meta' | 'store' | 'ensureProjectAccess' | 'linkedReader' | 'cwdFor' | 'projectTrusted' | 'uiPreferences' | 'children' | 'refusesDelegation'> & {
  readonly appSessions: Pick<AppSessions, 'buildingTextOf'>
  /** The operations a session's actions run, built over the manager for that session (assistant-seat.ts) */
  centraluToolsFor: (sessionId: string, hubView?: boolean) => CentraluTools
  readonly apps: Pick<SessionAppWiring, 'requireAppAccess' | 'appsHub'>
  /** The `mail` tool of a session: the mailbox answers, or says it is not there */
  mailTool: (sessionId: string, args: MailToolArgs) => Promise<{ text: string; isError?: boolean }>
  readonly selfCompaction: Pick<SelfCompaction, 'request'>
  /** Stops a session's turn, as the person's Stop does */
  interrupt: (sessionId: string) => void
}

/**
 * The tools a session is served and what its calls run with: its role in the role table (tools/roles.ts), its operations,
 * and the sessions its names resolve among. Every session has a role; the Assistant's is its own, every other session's
 * is `session`.
 */
export class SessionTools {
  constructor(private readonly host: SessionToolsHost) {}

  /** The role of a session here, or null when there is no such session */
  roleOf(sessionId: string): RoleName | null {
    const m = this.host.meta.get(sessionId)
    return m ? roleOf(isAssistantKind(m.kind)) : null
  }

  /** The role of a session row that may not be stored yet */
  roleOfRow(m: Pick<SessionInfo, 'kind'>): RoleName {
    return roleOf(isAssistantKind(m.kind))
  }

  /**
   * `isAssistantChild` over this host's rows: the Assistant is told by its row's kind, the folder by the stored one, or by `cwd` from a
   * caller that is making the session and has not stored it yet
   */
  assistantChild(m: Pick<SessionInfo, 'id' | 'projectId' | 'askedBy'>, cwd?: string): boolean {
    return isAssistantChild(
      { projectId: m.projectId, askedBy: m.askedBy ?? null, cwd: () => cwd ?? this.host.store.sessions.sessionCwd(m.id) },
      (id) => isAssistantKind(this.host.meta.get(id)?.kind),
    )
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
    const building = () => {
      const m = this.host.meta.get(sessionId)
      return m ? this.host.appSessions.buildingTextOf(m, this.host.cwdFor(m)) : null
    }
    return { sessionId, role, me: this.seat(sessionId), ops: this.ops(sessionId), dir: this.directory, guide: guideSeats, building, ...call }
  }

  /** The operations a session's actions run: the manager's for this session, with its mail, its apps and its own compaction */
  ops(sessionId: string): CentraluTools {
    const base = this.host.centraluToolsFor(sessionId)
    const access = () => this.host.apps.requireAppAccess()
    return {
      ...base,
      apps: () => this.host.apps.appsHub?.liveFor(sessionId) ?? null,
      findApps: async (query) => {
        // A linked machine's apps are asked for first (#1938): the list names them, and one that could not be asked is said
        const away = await access().refreshLinked(sessionId)
        const r = access().find(sessionId, query)
        return r.ok && away.length ? { ...r, away } : r
      },
      attachApp: async (app) => access().attach(sessionId, app),
      mail: (args) => this.host.mailTool(sessionId, args),
      compactSelf: (focus, then) => this.host.selfCompaction.request(sessionId, focus, then),
      stopSession: async (id) => {
        const linked = this.host.linkedReader
        if (linked?.machineOf(id)) return linked.interrupt(id)
        if (!this.host.meta.has(id)) return { ok: false, error: 'it is not running here.' }
        this.host.interrupt(id)
        return { ok: true }
      },
      projectId: async (ref) => {
        const r = await projectNamed(ref.trim(), this.host.store.projects.listProjects(), this.host.linkedReader)
        if (!r.ok) return r
        return 'here' in r ? { ok: true, id: r.here.id } : { ok: true, id: r.there.id, machine: { name: r.there.machine, project: r.there.name } }
      },
      startIn: async ({ projectId, task, consent, tool, name, machine }, signal) => {
        const deep = levelRefusal(this.host.meta.get(sessionId), this.host.uiPreferences())
        if (deep) return { ok: false, error: deep }
        if (machine) {
          // On a linked machine: its host judges the project's trust and its own cards; here, the caller's trust and the pair's consent
          const refused = this.host.refusesDelegation(sessionId, { linked: true }, { tool: 'create_session', target: `${machine.project} on ${machine.name}`, text: task })
          if (refused) return { ok: false, error: refused }
          if (consent) {
            const asked = await this.host.ensureProjectAccess(sessionId, projectId, 'delegate', { text: task, machine }, signal)
            if (!asked.ok) return asked
          }
          const r = await base.createSession({ project: projectId, firstMessage: task, reportBack: true, ...(tool ? { tool } : {}), ...(name ? { name } : {}) })
          return r.ok && r.sessionId ? { ok: true, sessionId: r.sessionId, name: r.name ?? name ?? '' } : { ok: false, error: r.error ?? 'the session could not be made there.' }
        }
        const project = this.host.store.projects.listProjects().find((p) => p.id === projectId)
        if (!project) return { ok: false, error: 'that project is not on this computer.' }
        // Everything that would refuse the start is said before the person is asked: a card for a start that cannot happen asks for nothing
        if (!this.host.projectTrusted(projectId)) return { ok: false, error: `the project ${JSON.stringify(project.name)} is not trusted, and no session starts in an untrusted project. The person can trust it in Centralu.` }
        const refused = this.host.refusesDelegation(sessionId, { projectId }, { tool: 'create_session', target: project.name, text: task })
        if (refused) return { ok: false, error: refused }
        if (consent) {
          const asked = await this.host.ensureProjectAccess(sessionId, projectId, 'delegate', { text: task }, signal)
          if (!asked.ok) return asked
        }
        const r = await base.createSession({ project: projectId, firstMessage: task, reportBack: true, ...(tool ? { tool } : {}), ...(name ? { name } : {}) })
        if (!r.ok || !r.sessionId) return { ok: false, error: r.error ?? 'the session could not be made.' }
        // Its starter, which `askedBy` names only within one project: the role table's `acts` reads it
        this.host.store.settings.setAppSetting(startedByKey(r.sessionId), sessionId)
        return { ok: true, sessionId: r.sessionId, name: r.name ?? name ?? '' }
      },
    }
  }
}

export type { LinkedSessions }

/** The tools each role is served, as the app guide lists them */
const guideSeats = (): GuideSeats => {
  const of = (role: RoleName) => servedTools(role).map((t) => ({ name: t.name, description: t.description }))
  return { assistant: of('assistant'), session: of('session') }
}
