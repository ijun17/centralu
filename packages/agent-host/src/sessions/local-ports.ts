import type { SessionCore } from './session-core.js'
import { taskMailOf } from './start-facts.js'
import type { StartAgentOpts } from './children/port.js'
import { errorMessage, isAssistantKind, type SessionInfo, type SettingsApplied } from '@cc/protocol'
import { listedSession, type SessionDirectory, type SessionRow } from '../kernel/session-ref.js'
import { labelOf } from './transcript-view.js'
import type { AppAccess } from '../apps/port.js'
import type { SessionContext } from './context/port.js'
import type { SessionAppWiring } from './session-app-wiring.js'
import type { ActOutcome, AppsPort, ChildRunResult, ArchiveHere, SessionReads, SettingsChange, SettingsHand, Sidebar, SessionsImpl, SessionsPort, StartOutcome } from './ports.js'
import { staleSessionHint } from './stale-session-id.js'
import { hinted, readable } from './session-reads.js'
import type { SessionTexts } from './session-texts.js'
import { readArgsOf } from './session-lines.js'
import { NO_EXTERNAL_APPS, requireService } from '../kernel/rpc-error.js'
import type { SessionsModules } from './other-modules.js'

/*
 * The sessions and apps ports on this computer (design §10), over the sessions module: each call runs for its caller's session
 * on the host's own operations for it.
 */
export type LocalPortsHost = Pick<SessionCore, 'meta' | 'store'> & {
  cwdFor: (m: SessionInfo) => string
  readonly localPortsTexts: LocalPortsTexts
  /** The one start entry (`AgentStartFlow.startAgent`) */
  startAgent: (callerId: string, opts: StartAgentOpts) => Promise<ChildRunResult>
  /** The one archive (`TrashFlow.archive`) */
  archive: (callerId: string, sessionId: string) => Promise<ArchiveHere>
  /** What a session reads of the others (session-reads.ts); `hubView`: a hub's window, with no calling session */
  sessionReads: (callerId: string, hubView?: boolean) => SessionReads
  readonly apps: Pick<SessionAppWiring, 'appAccess' | 'appsHub'>
  readonly context: Pick<SessionContext, 'compact'>
  /** Stops a session's turn, as the person's Stop does */
  interrupt: (sessionId: string) => void
  /** `SessionSettings.updateSettings`, by the hand that asked */
  updateSettings(sessionId: string, s: SettingsChange, by: SettingsHand): Promise<SessionInfo & { applied: SettingsApplied }>
  /** Why `tool` takes no such model or effort, as a start is refused for it (`SessionChildren.choiceError`), or null */
  choiceError(tool: string, model: string | undefined, effort: string | undefined, onModel: string | undefined): Promise<string | null>
  readonly sessionTexts: Pick<SessionTexts, 'staleId'>
}

/** This computer's sessions (design §10): one implementation of the sessions, with what only this computer has (its archive, its handoffs, compaction) */
export type LocalSessions = SessionsImpl & Pick<SessionsPort, 'compact'> & { directory: Pick<SessionDirectory, 'here' | 'archived' | 'heir'> }

export function localSessions(host: LocalPortsHost, modules: () => Pick<SessionsModules, 'mail'>): LocalSessions {
  const directory = localDirectory(host)
  return {
    directory,
    sidebar: () => directory.sidebar(),
    recall: async (caller, word, limit) => ({ lists: [(await host.sessionReads(caller).recall(word, limit)).hits] }),
    read: (caller, sessionId, o) => host.sessionReads(caller).readSession(sessionId, ...readArgsOf(o)),
    start: async (caller, o, place) => {
      const me = host.meta.get(caller)
      const project = place.here
      const elsewhere = project && project.id !== (me?.projectId ?? null) ? { id: project.id } : undefined
      const r = await host.startAgent(caller, {
        task: o.task, ...(o.worktree ? { worktree: true } : {}), ...(o.tool ? { tool: o.tool } : {}), ...(o.model ? { model: o.model } : {}), ...(o.effort ? { effort: o.effort } : {}),
        ...(o.difficulty ? { difficulty: o.difficulty } : {}), ...(o.name ? { name: o.name } : {}), ...(o.lsp ? { lsp: true } : {}),
        ...(elsewhere ? { project: elsewhere } : {}),
      })
      // W20 names the project the session went to, as the person's sidebar does
      return startOutcome(r, { project: project?.name ?? null, machine: null, worktree: o.worktree === true })
    },
    stop: (caller, sessionId) => act(host, modules, caller, sessionId, 'stop'),
    archive: (caller, sessionId) => act(host, modules, caller, sessionId, 'delete'),
    compact: (caller, focus, then) => host.context.compact(caller, focus, then),
    updateSettings: async (caller, sessionId, s, hand) => {
      if (sessionId === caller) return { ok: false, error: host.localPortsTexts.ownSettings }
      const target = host.meta.get(sessionId)
      if (!target || !readable(target)) return { ok: false, error: hinted(host.localPortsTexts.noSuchSession(sessionId), staleSessionHint(host, sessionId, readable, () => true, 'act')) }
      /*
       * A name the tool does not offer is refused with its list, as at a start, before a restart would fail on it; a new
       * model alone keeps the effort the session has, so that effort is checked against the new model
       */
      const effort = s.effort ?? (s.model ? target.effort : undefined)
      const wrong = await host.choiceError(target.tool, s.model ?? undefined, effort ?? undefined, s.model ?? target.model ?? undefined)
      if (wrong) return { ok: false, error: wrong }
      /*
       * A running turn is never blocked (#164): the change applies once it ends, as the person's own does. It is broadcast as this
       * hand's (#30), so the screen toasts it: to the person, a value another hand changed looks like one that changed by itself
       */
      try {
        const info = await host.updateSettings(sessionId, s, hand)
        return { ok: true, ...(info.applied === 'after_turn' ? { deferred: true } : {}) }
      } catch (e) {
        return { ok: false, error: errorMessage(e) }
      }
    },
  }
}

/** Where names and ids resolve on this computer: its sessions, its archive and the handoff record; and its part of the sidebar */
export function localDirectory(host: Pick<LocalPortsHost, 'meta' | 'store'>): LocalSessions['directory'] & { sidebar(): Promise<Sidebar> } {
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
    heir: (id) => {
      const heirs = host.store.handoffs.handoffHeirs(id).filter((h) => !h.trashed && host.meta.has(h.sessionId))
      return heirs[0]?.sessionId ?? null
    },
    sidebar: async () => {
      // The window's tree, among the sessions of the same project
      const inProjectOf = (s: SessionInfo) => (id: string) => host.meta.get(id)?.projectId === s.projectId
      return {
        projects: host.store.projects.listProjects().map((p) => ({ id: p.id, name: p.name, machine: null, machineId: null, trusted: p.trusted })),
        sessions: [...host.meta.values()].map((s) => listedSession(liveRow(s), s.parentSessionId, inProjectOf(s), lastActive(s.id))),
      }
    },
  }
}

export function startOutcome(r: ChildRunResult, where: { project: string | null; machine: string | null; worktree: boolean }): StartOutcome {
  if (!r.ok) return { state: 'refused', text: r.error }
  if (r.state === 'pending') return { state: 'waiting' }
  return { state: 'started', session: { id: r.sessionId, name: r.sessionName }, taskMail: taskMailOf(r), ...(r.notice ? { note: r.notice } : {}), ...where }
}

/**
 * A stop or an archive, for a caller the role table let act on the session. A stop is the person's Stop, with the caller named, so the
 * senders of mail the session owed are told who stopped it (W19; provisional, owner question Q3). An archive is the one archive
 * (`TrashFlow.archive`), for the Assistant and for a session archiving its own child in any project (design §3, §6)
 */
async function act(host: LocalPortsHost, modules: () => Pick<SessionsModules, 'mail'>, caller: string, sessionId: string, action: 'stop' | 'delete'): Promise<ActOutcome> {
  const target = host.meta.get(sessionId)
  const named = { id: sessionId, name: target?.name ?? sessionId }
  if (action === 'delete') {
    const r = await host.archive(caller, sessionId)
    if (r.state === 'done') return { state: 'done', session: named }
    return r
  }
  if (!target) return { state: 'refused', text: host.localPortsTexts.notRunningHere }
  const address = modules().mail.view.addressOf(caller)
  if (address) modules().mail.view.stoppedBy(sessionId, address)
  host.interrupt(sessionId)
  return { state: 'done', session: named }
}

export function localApps(host: LocalPortsHost, modules: () => Pick<SessionsModules, 'apps'>): AppsPort {
  const access = (): AppAccess => requireService(host.apps.appAccess, NO_EXTERNAL_APPS)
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
      const ref = self ? modules().apps.sessions.editableApp(host.cwdFor(self), app) : { refused: host.localPortsTexts.callerGoneLower }
      if ('refused' in ref) return { ok: false, text: ref.refused, ...('notEditable' in ref && ref.notEditable ? { notEditable: true as const } : {}) }
      const r = await modules().apps.sessions.checkApp(ref)
      return { ok: true, checked: { app: ref.appId, restarted: r.restarted, findings: r.findings, notes: r.notes } }
    },
  }
}/** A ports call's refusals an agent reads, which the MCP module words (`LOCAL_PORTS_TEXTS`, tools/seat-texts.ts) */
export type LocalPortsTexts = {
  notStopped: string
  notRunningHere: string
  callerGoneLower: string
  ownSettings: string
  noSuchSession(id: string): string
}

