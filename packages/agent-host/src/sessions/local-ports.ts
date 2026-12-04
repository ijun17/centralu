import { taskMailOf } from './start-facts.js'
import type { AgentSessionOpts, ChildRunResult, SessionReads, StartAgentOpts } from '../adapters/contract.js'
import type { TrashAnswer, TrashRequest } from './trash-flow.js'
import { isAssistantKind, sidebarParentOf, type SessionInfo } from '@cc/protocol'
import type { ListedSession, ProjectRow, SessionDirectory, SessionRow } from '../session-ref.js'
import { labelOf } from './transcript-view.js'
import type { AppAccess } from './app-access.js'
import type { AppSessions } from './app-sessions.js'
import type { DelegationHost } from './delegation-host.js'
import { projectNamed } from './project-lookup.js'
import type { SelfCompaction } from './self-compaction.js'
import type { SessionAppWiring } from './session-app-wiring.js'
import type { ActOutcome, AppsPort, SessionsPort, StartOutcome } from './ports.js'
import { toolLinesOf } from './session-lines.js'

/*
 * The sessions and apps ports on this computer (design §10), over the session manager: each call runs for its caller's session
 * on the host's own operations for it.
 */

export type LocalPortsHost = Pick<DelegationHost, 'meta' | 'store' | 'ensureProjectAccess' | 'linkedReader' | 'tellStart' | 'stoppedBy' | 'uiPreferences' | 'cwdFor'> & {
  /** The one start entry (`AgentStartFlow.startAgent`) */
  startAgent: (callerId: string, opts: StartAgentOpts) => Promise<ChildRunResult>
  /** An archive of the caller's own child (`DelegationFlow.agentSession`) */
  agentSession: (callerId: string, opts: AgentSessionOpts) => Promise<ChildRunResult>
  /** The session archive's commands (`TrashFlow.run`) */
  trashRequest: (callerId: string, req: TrashRequest, signal?: AbortSignal) => Promise<TrashAnswer>
  /** What a session reads of the others (session-reads.ts); `hubView`: a hub's window, with no calling session */
  sessionReads: (callerId: string, hubView?: boolean) => SessionReads
  readonly apps: Pick<SessionAppWiring, 'requireAppAccess' | 'appsHub'>
  readonly appSessions: Pick<AppSessions, 'editableApp' | 'checkApp'>
  readonly selfCompaction: Pick<SelfCompaction, 'request'>
  /** Stops a session's turn, as the person's Stop does */
  interrupt: (sessionId: string) => void
  /** `SessionTrash.keptByStar`: the one rule an archive reads */
  keptByStar: (sessionId: string) => boolean
  /** The session that started a child on a linked machine (`RemoteAgents.of`), which archives it the child's way */
  remoteStarter: (sessionId: string) => string | undefined
}

export function localSessions(host: LocalPortsHost): SessionsPort {
  return {
    directory: localDirectory(host),
    recall: (caller, word, limit) => host.sessionReads(caller).recall(word, limit),
    read: (caller, sessionId, o) =>
      host.sessionReads(caller).readSession(sessionId, o.turns === undefined ? undefined : o.turns * 2, {
        tools: toolLinesOf(o.full === true),
        ...(o.around !== undefined ? { around: o.around } : {}),
        ...(o.before !== undefined ? { before: o.before } : {}),
        ...(o.from !== undefined ? { from: o.from } : {}),
      }),
    start: async (caller, o, consent) => {
      const me = host.meta.get(caller)
      const ref = o.project?.trim()
      const named = ref ? await projectNamed(ref, host.store.projects.listProjects(), host.linkedReader) : null
      if (named && !named.ok) return { state: 'refused', text: named.error, ...(named.like ? { like: named.like } : {}) }
      const there = named && 'there' in named ? named.there : undefined
      const project = named ? ('here' in named ? named.here : named.there) : host.store.projects.listProjects().find((p) => p.id === me?.projectId)
      const elsewhere = project && project.id !== (me?.projectId ?? null) ? { id: project.id, consent: consent(project.id), ...(there ? { there } : {}) } : undefined
      const r = await host.startAgent(caller, {
        task: o.task, ...(o.worktree ? { worktree: true } : {}), ...(o.tool ? { tool: o.tool } : {}), ...(o.difficulty ? { difficulty: o.difficulty } : {}), ...(o.machine ? { machine: o.machine } : {}), ...(o.name ? { name: o.name } : {}), ...(o.lsp ? { lsp: true } : {}),
        ...(elsewhere ? { project: elsewhere } : {}),
      })
      // W20 names the project the session went to, as the person's sidebar does
      return startOutcome(r, there ? { project: there.name, machine: there.machine, worktree: false } : { project: project?.name ?? null, machine: o.machine ?? null, worktree: o.worktree === true })
    },
    stop: (caller, sessionId) => act(host, caller, sessionId, 'stop'),
    archive: (caller, sessionId) => act(host, caller, sessionId, 'delete'),
    compact: (caller, focus, then) => host.selfCompaction.request(caller, focus, then),
  }
}

/** Where names and ids resolve: this host's sessions, its archive, the linked machines' mirror and the handoff record */
function localDirectory(host: LocalPortsHost): SessionDirectory {
  const liveRow = (s: SessionInfo): SessionRow => ({
    id: s.id, name: labelOf(host.store.messages, s), project: s.projectId, state: s.state, isAssistant: isAssistantKind(s.kind), startedBy: s.askedBy ?? null, ...(s.starred ? { starred: true } : {}),
  })
  /** When a session last said or did something, in ms; 0 when it has said nothing */
  const lastActive = (sessionId: string): number => {
    const ts = host.store.messages.loadMessages(sessionId, 1).at(-1)?.ts
    return ts ? new Date(ts).getTime() || 0 : 0
  }
  return {
    here: () => [...host.meta.values()].map(liveRow),
    archived: (prefix) =>
      host.store.trash
        .listTrash()
        .filter((t) => t.id.toLowerCase().startsWith(prefix))
        .flatMap((t) => {
          const live = host.meta.get(t.id)
          if (live) return [liveRow(live)]
          const archived = host.store.trash.trashedSession(t.id)
          return archived ? [{ ...liveRow(archived.session), project: archived.record.projectId, archived: true }] : []
        }),
    remote: () => host.linkedReader?.mirrored() ?? [],
    heir: (id) => {
      const heirs = host.store.handoffs.handoffHeirs(id).filter((h) => !h.trashed && host.meta.has(h.sessionId))
      return heirs[0]?.sessionId ?? null
    },
    sidebar: async () => {
      const linked = await host.linkedReader?.projects()
      const projects: ProjectRow[] = [
        ...host.store.projects.listProjects().map((p) => ({ id: p.id, name: p.name, machine: null, machineId: null, trusted: p.trusted })),
        ...(linked?.projects ?? []).map((p) => ({ id: p.id, name: p.name, machine: p.machine, machineId: p.machineId, trusted: p.trusted ?? null, ...(p.away ? { away: p.away } : {}) })),
      ]
      // The window's tree, among the sessions of the same project
      const inProjectOf = (s: SessionInfo) => (id: string) => host.meta.get(id)?.projectId === s.projectId
      const sessions: ListedSession[] = [
        ...[...host.meta.values()].map((s) => ({ ...liveRow(s), parent: sidebarParentOf(s, inProjectOf(s)), lastActive: lastActive(s.id), starred: s.starred === true })),
        ...(host.linkedReader?.mirrored() ?? []).map((r) => ({ ...r, parent: r.startedBy, lastActive: 0, starred: false })),
      ]
      return { projects, sessions }
    },
  }
}

function startOutcome(r: ChildRunResult, where: { project: string | null; machine: string | null; worktree: boolean }): StartOutcome {
  if (!r.ok) return { state: 'refused', text: r.error }
  if (r.state === 'pending') return { state: 'waiting', ...(r.lowMemory ? { lowMemory: { available: r.lowMemory.available, floor: r.lowMemory.floor } } : {}), ...(r.settingUp ? { settingUp: true } : {}) }
  return { state: 'started', session: { id: r.sessionId, name: r.sessionName }, taskMail: taskMailOf(r), ...(r.notice ? { note: r.notice } : {}), ...where }
}

/**
 * A stop or an archive. A stop is the person's Stop, with the caller named, so the senders of mail the session owed are told who stopped it
 * (W19; provisional, owner question Q3). An archive of the caller's own child in its own project goes the child's way (a worktree's branch is set aside), any
 * other the general way
 */
async function act(host: LocalPortsHost, caller: string, sessionId: string, action: 'stop' | 'delete'): Promise<ActOutcome> {
  if (action === 'delete' && host.keptByStar(sessionId)) return { state: 'starred' }
  const target = host.meta.get(sessionId)
  const named = { id: sessionId, name: target?.name ?? sessionId }
  const own = (target?.askedBy === caller && target.projectId === host.meta.get(caller)?.projectId) || host.remoteStarter(sessionId) === caller
  if (action === 'delete' && own) {
    const r = await host.agentSession(caller, { sessionId, action })
    if (!r.ok) return { state: 'refused', text: r.error }
    const session = { id: r.sessionId, name: r.sessionName }
    const kept = r.state === 'deleted' && r.setAside && r.setAside.commits + r.setAside.changedFiles > 0 ? { branch: r.branch, commits: r.setAside.commits, changedFiles: r.setAside.changedFiles } : undefined
    const note = r.state === 'deleted' ? [r.warning, r.note].filter(Boolean).join(' ') : ''
    return { state: 'done', session, ...(kept ? { kept } : {}), ...(note ? { note } : {}) }
  }
  if (action === 'stop') {
    const linked = host.linkedReader
    if (linked?.machineOf(sessionId)) {
      const r = await linked.interrupt(sessionId)
      return r.ok ? { state: 'done', session: named } : { state: 'refused', text: r.error ?? 'it could not be stopped.' }
    }
    if (!target) return { state: 'refused', text: 'it is not running here.' }
    host.stoppedBy(sessionId, caller)
    host.interrupt(sessionId)
    return { state: 'done', session: named }
  }
  // The archive's delete_session, which only the Assistant runs (TrashFlow)
  if (!isAssistantKind(host.meta.get(caller)?.kind)) return { state: 'refused', text: 'Only the Assistant manages the session archive' }
  const r = await host.trashRequest(caller, { action: 'delete_session', sessionId })
  return r.ok ? { state: 'done', session: named, note: r.text } : { state: 'refused', text: r.error }
}

export function localApps(host: LocalPortsHost): AppsPort {
  const access = (): AppAccess => host.apps.requireAppAccess()
  return {
    live: (caller) => host.apps.appsHub?.liveFor(caller) ?? null,
    find: async (caller, words) => {
      // A linked machine's apps are asked for first (#1938): the list names them, and one that could not be asked is said
      const away = await access().refreshLinked(caller)
      const r = access().find(caller, words)
      return r.ok && away.length ? { ...r, away } : r
    },
    reach: async (caller, app) => {
      const r = await access().attach(caller, app)
      return r.ok ? { ok: true, server: r.server } : r
    },
    // An app it can edit (design §6 "app check"), which the runtime's own gate checks
    check: async (caller, app) => {
      const self = host.meta.get(caller)
      const ref = self ? host.appSessions.editableApp(self, host.cwdFor(self), app) : { refused: 'this session is gone.' }
      if ('refused' in ref) return { ok: false, text: ref.refused, ...('notEditable' in ref && ref.notEditable ? { notEditable: true as const } : {}) }
      const r = await host.appSessions.checkApp(ref)
      return { ok: r.ok, text: r.text }
    },
  }
}
