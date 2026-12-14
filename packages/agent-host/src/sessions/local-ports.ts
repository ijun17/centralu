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

export type LocalPortsHost = Pick<SessionCore, 'meta' | 'store'> & {
  cwdFor: (m: SessionInfo) => string
  readonly localPortsTexts: LocalPortsTexts
  startAgent: (callerId: string, opts: StartAgentOpts) => Promise<ChildRunResult>
  archive: (callerId: string, sessionId: string) => Promise<ArchiveHere>
  sessionReads: (callerId: string, hubView?: boolean) => SessionReads
  readonly apps: Pick<SessionAppWiring, 'appAccess' | 'appsHub'>
  readonly context: Pick<SessionContext, 'compact'>
  interrupt: (sessionId: string) => void
  updateSettings(sessionId: string, s: SettingsChange, by: SettingsHand): Promise<SessionInfo & { applied: SettingsApplied }>
  choiceError(tool: string, model: string | undefined, effort: string | undefined, onModel: string | undefined): Promise<string | null>
  readonly sessionTexts: Pick<SessionTexts, 'staleId'>
}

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
      return startOutcome(r, { project: project?.name ?? null, machine: null, worktree: o.worktree === true })
    },
    stop: (caller, sessionId) => act(host, modules, caller, sessionId, 'stop'),
    archive: (caller, sessionId) => act(host, modules, caller, sessionId, 'delete'),
    compact: (caller, focus, then) => host.context.compact(caller, focus, then),
    updateSettings: async (sessionId, s, hand) => {
      const target = host.meta.get(sessionId)
      if (!target || !readable(target)) return { ok: false, error: hinted(host.localPortsTexts.noSuchSession(sessionId), staleSessionHint(host, sessionId, readable, () => true, 'act')) }
      const effort = s.effort ?? (s.model ? target.effort : undefined)
      const wrong = await host.choiceError(target.tool, s.model ?? undefined, effort ?? undefined, s.model ?? target.model ?? undefined)
      if (wrong) return { ok: false, error: wrong }
      try {
        const info = await host.updateSettings(sessionId, s, hand)
        return { ok: true, ...(info.applied === 'after_turn' ? { deferred: true } : {}) }
      } catch (e) {
        return { ok: false, error: errorMessage(e) }
      }
    },
  }
}

export function localDirectory(host: Pick<LocalPortsHost, 'meta' | 'store'>): LocalSessions['directory'] & { sidebar(): Promise<Sidebar> } {
  const liveRow = (s: SessionInfo): SessionRow => ({
    id: s.id, name: labelOf(host.store.messages, s), project: s.projectId, state: s.state, isAssistant: isAssistantKind(s.kind), startedBy: s.askedBy ?? null, ...(s.starred ? { starred: true } : {}),
  })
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
      const inProjectOf = (s: SessionInfo) => (id: string) => host.meta.get(id)?.projectId === s.projectId
      return {
        projects: host.store.projects.listProjects().map((p) => {
          const placeOf = host.store.projects.placeOf(p.id)?.projectId
          return { id: p.id, name: p.name, machine: null, machineId: null, trusted: p.trusted, ...(placeOf ? { placeOf } : {}) }
        }),
        sessions: [...host.meta.values()].map((s) => listedSession(liveRow(s), s.parentSessionId, inProjectOf(s), lastActive(s.id))),
      }
    },
  }
}

export function startOutcome(r: ChildRunResult, where: { project: string | null; machine: string | null; worktree: boolean }): StartOutcome {
  if (!r.ok) return { state: 'refused', text: r.error }
  return { state: 'started', session: { id: r.sessionId, name: r.sessionName }, taskMail: taskMailOf(r), ...(r.notice ? { note: r.notice } : {}), ...where }
}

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
      const away = await access().refreshLinked(caller)
      const r = access().find(caller, words)
      return r.ok && away.length ? { ...r, away } : r
    },
    reach: async (caller, app) => {
      const r = await access().attach(caller, app)
      return r.ok ? { ok: true, server: r.server } : r
    },
    check: async (caller, app) => {
      const self = host.meta.get(caller)
      const ref = self ? modules().apps.sessions.editableApp(host.cwdFor(self), app) : { refused: host.localPortsTexts.callerGoneLower }
      if ('refused' in ref) return { ok: false, text: ref.refused, ...('notEditable' in ref && ref.notEditable ? { notEditable: true as const } : {}) }
      const r = await modules().apps.sessions.checkApp(ref)
      return { ok: true, checked: { app: ref.appId, restarted: r.restarted, findings: r.findings, notes: r.notes } }
    },
  }
}
export type LocalPortsTexts = {
  notStopped: string
  notRunningHere: string
  callerGoneLower: string
  noSuchSession(id: string): string
}

