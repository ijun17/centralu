import { isAssistantKind, type SessionInfo } from '@cc/protocol'
import { isAssistantChild } from './assistant-home.js'
import type { MailToolArgs } from '../mail/tool.js'
import type { CentraluTools, LinkedSessions, SessionToolCalls } from '../adapters/contract.js'
import type { RoleName } from '../apps/contract.js'
import type { DelegationHost } from './delegation-flow.js'
import type { SessionAppWiring } from './session-app-wiring.js'
import type { SelfCompaction } from './self-compaction.js'
import type { GuideSeats } from './app-guide.js'
import { matchProjects } from './ask-project.js'
import { ROLES, roleOf } from '../tools/roles.js'
import type { ToolContext } from '../tools/context.js'
import { runTool, servedTools } from '../tools/runner.js'
import type { SessionDirectory, SessionRow } from '../tools/session-ref.js'
import { labelOf } from './transcript-view.js'

/**
 * What a session's tools reach of the session manager, typed as the manager declares each member. The manager builds it
 * with getters for its fields (`SessionManager.parts`), so each is read when used, never kept.
 */
export type SessionToolsHost = Pick<DelegationHost, 'meta' | 'store' | 'ensureProjectAccess' | 'linkedReader'> & {
  /** The operations a session's actions run, built over the manager for that session (assistant-seat.ts) */
  centraluToolsFor: (sessionId: string, hubView?: boolean) => CentraluTools
  readonly apps: Pick<SessionAppWiring, 'requireAppAccess' | 'appsHub'>
  /** The `mail` tool of a session: the mailbox answers, or says it is not there */
  mailTool: (sessionId: string, args: MailToolArgs, signal?: AbortSignal) => Promise<{ text: string; isError?: boolean }>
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
    return { id: s.id, name: labelOf(this.host.store.messages, s), project: s.projectId, state: s.state, isAssistant: isAssistantKind(s.kind), startedBy: s.askedBy ?? null }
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
  }

  /** A session's tools as an adapter serves them: its role, and the one door its calls go through, read at each call */
  calls(m: Pick<SessionInfo, 'id' | 'kind'>): SessionToolCalls {
    return {
      role: this.roleOfRow(m),
      run: async (name, input, call) => {
        const ctx = this.context(m.id, call)
        return ctx ? runTool(ctx, name, input) : { text: 'This session is gone.', isError: true }
      },
    }
  }

  /** What one call of a tool by this session runs with, or null when the session is gone */
  context(sessionId: string, call: { signal?: AbortSignal; callId?: string; waitMs?: number } = {}): ToolContext | null {
    const role = this.roleOf(sessionId)
    if (!role) return null
    return { sessionId, role, me: this.seat(sessionId), ops: this.ops(sessionId), dir: this.directory, guide: guideSeats, ...call }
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
      detachApp: async (app) => access().detach(sessionId, app),
      mail: (args, signal) => this.host.mailTool(sessionId, args, signal),
      compactSelf: (focus, then) => this.host.selfCompaction.request(sessionId, focus, then),
      stopSession: async (id) => {
        const linked = this.host.linkedReader
        if (linked?.machineOf(id)) return linked.interrupt(id)
        if (!this.host.meta.has(id)) return { ok: false, error: 'it is not running here.' }
        this.host.interrupt(id)
        return { ok: true }
      },
      projectId: async (ref) => {
        const all = this.host.store.projects.listProjects()
        const matched = matchProjects(ref.trim(), all.map((p) => ({ id: p.id, name: p.name, machine: null, machineId: null })), { everyOne: true })
        if (matched.length > 1) return { ok: false, error: `more than one project is called ${JSON.stringify(ref)}: ${matched.map((p) => `${p.name} [${p.id}]`).join(', ')}.` }
        const [only] = matched
        return only ? { ok: true, id: only.id } : { ok: false, error: `no project is called ${JSON.stringify(ref)}.` }
      },
      consentToStart: (projectId, task, signal) => this.host.ensureProjectAccess(sessionId, projectId, 'delegate', { text: task }, signal),
    }
  }
}

export type { LinkedSessions }

/** The tools each role is served, as the app guide lists them */
const guideSeats = (): GuideSeats => {
  const of = (role: RoleName) => servedTools(role).map((t) => ({ name: t.name, description: t.description }))
  return { assistant: of('assistant'), session: of('session') }
}
