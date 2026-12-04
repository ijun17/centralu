import type { ChildRunResult, CentraluTools, SessionReads } from '../adapters/contract.js'
import { isAssistantKind, sidebarParentOf, type SessionInfo } from '@cc/protocol'
import type { ListedSession, ProjectRow, SessionDirectory, SessionRow } from '../session-ref.js'
import { labelOf } from './transcript-view.js'
import type { AppAccess } from './app-access.js'
import type { DelegationHost } from './delegation-host.js'
import { projectNamed } from './project-lookup.js'
import type { SelfCompaction } from './self-compaction.js'
import type { SessionAppWiring } from './session-app-wiring.js'
import type { ActOutcome, AppsPort, SessionsPort, StartOpts, StartOutcome } from './ports.js'
import { toolLinesOf } from './session-lines.js'
import { agentChoice } from './start-agent.js'

/*
 * The sessions and apps ports on this computer (design §10), over the session manager: each call runs for its caller's session
 * on the host's own operations for it.
 */

export type LocalPortsHost = Pick<DelegationHost, 'meta' | 'store' | 'ensureProjectAccess' | 'linkedReader' | 'tellStart' | 'stoppedBy' | 'uiPreferences'> & {
  /** The operations the host runs for a session (assistant-seat.ts) */
  centraluToolsFor: (sessionId: string, hubView?: boolean) => CentraluTools
  /** What a session reads of the others (session-reads.ts); `hubView`: a hub's window, with no calling session */
  sessionReads: (callerId: string, hubView?: boolean) => SessionReads
  readonly apps: Pick<SessionAppWiring, 'requireAppAccess' | 'appsHub'>
  readonly selfCompaction: Pick<SelfCompaction, 'request'>
  /** Stops a session's turn, as the person's Stop does */
  interrupt: (sessionId: string) => void
  /** `SessionTrash.keptByStar`: the one rule an archive reads */
  keptByStar: (sessionId: string) => boolean
  /** The session that started a child on a linked machine (`RemoteAgents.of`), which archives it the child's way */
  remoteStarter: (sessionId: string) => string | undefined
}

export function localSessions(host: LocalPortsHost): SessionsPort {
  const ops = (caller: string) => host.centraluToolsFor(caller)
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
      const projectId = named?.ok ? ('here' in named ? named.here.id : named.there.id) : (me?.projectId ?? null)
      // W20 names the project the session went to, as the person's sidebar does
      const projectName = named?.ok ? ('here' in named ? named.here.name : named.there.name) : (host.store.projects.listProjects().find((p) => p.id === projectId)?.name ?? null)
      const own = projectId === (me?.projectId ?? null) || projectId === null
      if (!own && o.machine) return { state: 'refused', text: 'machine is for a session in your own project.' }
      const there = named?.ok && 'there' in named ? named.there : undefined
      if (there) {
        // The link carries no worktree for a session it makes there
        if (o.worktree) return { state: 'refused', text: `a worktree is made only in a project on this computer; ${JSON.stringify(there.name)} is on ${there.machine}.` }
        return startThere(host, ops(caller), caller, o, { id: there.id, name: there.name, machine: there.machine, defaultTool: there.defaultTool }, consent(there.id))
      }
      // One start for the caller's own project, another on this computer and none (design §6): the child is the caller's, given its task as mail
      const r = await ops(caller).startAgent({
        task: o.task, ...(o.worktree ? { worktree: true } : {}), ...(o.tool ? { tool: o.tool } : {}), ...(o.difficulty ? { difficulty: o.difficulty } : {}), ...(o.machine ? { machine: o.machine } : {}), ...(o.name ? { name: o.name } : {}), ...(o.lsp ? { lsp: true } : {}),
        ...(!own && projectId ? { project: { id: projectId, consent: consent(projectId) } } : {}),
      })
      return startOutcome(r, { project: projectName, machine: o.machine ?? null, worktree: o.worktree === true })
    },
    stop: (caller, sessionId) => act(host, ops(caller), caller, sessionId, 'stop'),
    archive: (caller, sessionId) => act(host, ops(caller), caller, sessionId, 'delete'),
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
  return { state: 'started', session: { id: r.sessionId, name: r.sessionName }, ...(r.taskMail ? { taskMail: r.taskMail } : {}), ...(r.notice ? { note: r.notice } : {}), ...where }
}

/**
 * A session started on a task in a project of a linked machine, made over the link: a child there is level 1 there (design §6). Behind the pair
 * card it answers at once (design §3), and the caller hears how it ended by a notice (design §12)
 */
async function startThere(
  host: LocalPortsHost,
  base: CentraluTools,
  caller: string,
  o: StartOpts,
  there: { id: string; name: string; machine: string; defaultTool?: string | null },
  consent: boolean,
): Promise<StartOutcome> {
  // The difficulty's model the person chose in Settings, as for a child on this computer
  const tool = o.tool ?? there.defaultTool ?? undefined
  const { model, effort } = o.difficulty && tool ? agentChoice({ difficulty: o.difficulty }, undefined, host.uiPreferences().agentModels?.[tool], tool) : {}
  const make = async (): Promise<StartOutcome> => {
    const r = await base.createSession({ project: there.id, firstMessage: o.task, reportBack: true, ...(o.tool ? { tool: o.tool } : {}), ...(o.name ? { name: o.name } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}) })
    // The task went as mail from the caller across the link, which needs the session's reply (design §6), as W20 names it
    return r.ok && r.sessionId
      ? { state: 'started', session: { id: r.sessionId, name: r.name ?? o.name ?? '' }, ...(r.taskMail ? { taskMail: r.taskMail } : {}), project: there.name, machine: there.machine, worktree: false }
      : { state: 'refused', text: r.error ?? 'the session could not be made there.' }
  }
  if (!consent) return make()
  const told = (r: StartOutcome) => host.tellStart(caller, r.state === 'started' ? { started: r } : { notStarted: { task: o.task, why: r.state === 'refused' ? r.text : 'No session was created.' } })
  void host.ensureProjectAccess(caller, there.id, 'delegate', { text: o.task, machine: { name: there.machine, project: there.name } }).then(async (asked) => told(asked.ok ? await make() : { state: 'refused', text: asked.error }))
  return { state: 'waiting' }
}

/**
 * A stop or an archive. A stop is the person's Stop, with the caller named, so the senders of mail the session owed are told who stopped it
 * (W19; provisional, owner question Q3). An archive of the caller's own child in its own project goes the child's way (a worktree's branch is set aside), any
 * other the general way
 */
async function act(host: LocalPortsHost, base: CentraluTools, caller: string, sessionId: string, action: 'stop' | 'delete'): Promise<ActOutcome> {
  if (action === 'delete' && host.keptByStar(sessionId)) return { state: 'starred' }
  const target = host.meta.get(sessionId)
  const named = { id: sessionId, name: target?.name ?? sessionId }
  const own = (target?.askedBy === caller && target.projectId === host.meta.get(caller)?.projectId) || host.remoteStarter(sessionId) === caller
  if (action === 'delete' && own) {
    const r = await base.agentSession({ sessionId, action })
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
  const r = await base.trash?.({ action: 'delete_session', sessionId })
  if (!r) return { state: 'refused', text: 'this session cannot do that here.' }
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
    check: (caller, app) => host.centraluToolsFor(caller).checkApp(app),
  }
}
