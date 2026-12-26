import type { SessionAppWiring, TurnInputs } from './port.js'
import type { SessionAccess } from './session-access.js'
import type { SessionSettings } from './session-settings.js'
import type { SessionArchive } from './archive/port.js'
import type { SessionCore } from './session-core.js'
import { taskMailOf } from './start-facts.js'
import type { SessionChildren } from './children/port.js'
import { errorMessage, isAssistantKind, type SessionInfo } from '@cc/protocol'
import { listedSession, type SessionDirectory, type SessionRow } from '../kernel/session-ref.js'
import { labelOf } from './transcript-view.js'
import type { MiniappAccess } from '../miniapps/port.js'
import type { SessionContext } from './context/port.js'
import type { ActOutcome, AppsPort, ChildRunResult, SessionReads, Sidebar, SessionsImpl, SessionsPort, StartOutcome } from './ports.js'
import { staleSessionHint } from './stale-session-id.js'
import { hinted, readable } from './session-reads.js'
import type { SessionTexts } from './session-texts.js'
import { readArgsOf } from './session-lines.js'
import { NO_EXTERNAL_APPS, requireService } from '../kernel/rpc-error.js'
import type { SessionsModules } from './other-modules.js'

export type LocalPortsHost = Pick<SessionCore, 'meta' | 'store'> & {
  readonly localPortsTexts: LocalPortsTexts
  readonly sessionTexts: Pick<SessionTexts, 'staleId'>
}

export type LocalPortsOwn = {
  readonly access: Pick<SessionAccess, 'cwdFor'>
  readonly apps: Pick<SessionAppWiring, 'appAccess' | 'appsHub'>
  readonly archive: Pick<SessionArchive, 'archive'>
  readonly children: Pick<SessionChildren, 'choiceError' | 'start'>
  readonly context: Pick<SessionContext, 'compact'>
  readonly inputs: Pick<TurnInputs, 'interrupt'>
  readonly sessionSettings: Pick<SessionSettings, 'updateSettings'>
  sessionReads(callerId: string, hubView?: boolean): SessionReads
}

export type LocalSessions = SessionsImpl & Pick<SessionsPort, 'compact'> & { directory: Pick<SessionDirectory, 'here' | 'archived' | 'heir'> }

export function localSessions(host: LocalPortsHost, own: () => LocalPortsOwn, modules: () => Pick<SessionsModules, 'mail'>): LocalSessions {
  const directory = localDirectory(host)
  return {
    directory,
    sidebar: () => directory.sidebar(),
    recall: async (caller, word, limit) => ({ lists: [(await own().sessionReads(caller).recall(word, limit)).hits] }),
    read: (caller, sessionId, o) => own().sessionReads(caller).readSession(sessionId, ...readArgsOf(o)),
    start: async (caller, o, place) => {
      const me = host.meta.get(caller)
      const project = place.here
      const elsewhere = project && project.id !== (me?.projectId ?? null) ? { id: project.id } : undefined
      const r = await own().children.start(caller, {
        task: o.task, ...(o.worktree ? { worktree: true } : {}), ...(o.tool ? { tool: o.tool } : {}), ...(o.model ? { model: o.model } : {}), ...(o.effort ? { effort: o.effort } : {}),
        ...(o.difficulty ? { difficulty: o.difficulty } : {}), ...(o.name ? { name: o.name } : {}), ...(o.lsp ? { lsp: true } : {}), ...(o.startTexts ? { startTexts: o.startTexts } : {}),
        ...(elsewhere ? { project: elsewhere } : {}),
      })
      return startOutcome(r, { project: project?.name ?? null, machine: null, worktree: o.worktree === true })
    },
    stop: (caller, sessionId) => act(host, own, modules, caller, sessionId, 'stop'),
    archive: (caller, sessionId) => act(host, own, modules, caller, sessionId, 'delete'),
    compact: (caller, focus, then) => own().context.compact(caller, focus, then),
    updateSettings: async (sessionId, s, hand) => {
      const target = host.meta.get(sessionId)
      if (!target || !readable(target)) return { ok: false, error: hinted(host.localPortsTexts.noSuchSession(sessionId), staleSessionHint(host, sessionId, readable, () => true, 'act')) }
      const effort = s.effort ?? (s.model ? target.effort : undefined)
      const wrong = await own().children.choiceError(target.tool, s.model ?? undefined, effort ?? undefined, s.model ?? target.model ?? undefined)
      if (wrong) return { ok: false, error: wrong }
      try {
        const info = await own().sessionSettings.updateSettings(sessionId, s, hand)
        return { ok: true, ...(info.applied === 'after_turn' ? { deferred: true } : {}) }
      } catch (e) {
        return { ok: false, error: errorMessage(e) }
      }
    },
  }
}

export function localDirectory(host: Pick<LocalPortsHost, 'meta' | 'store'>): LocalSessions['directory'] & { sidebar(): Promise<Sidebar> } {
  const liveRow = (s: SessionInfo): SessionRow => ({
    id: s.id, name: labelOf(host.store.messages, s), project: s.projectId, state: s.state, pendingApproval: s.pendingApproval, pendingQuestions: s.pendingQuestions, isAssistant: isAssistantKind(s.kind), startedBy: s.askedBy ?? null, ...(s.starred ? { starred: true } : {}),
  })
  const lastActive = (sessionId: string): number => {
    const ts = host.store.messages.loadMessages(sessionId, 1).at(-1)?.ts
    return ts ? new Date(ts).getTime() || 0 : 0
  }
  return {
    here: () => [...host.meta.values()].map(liveRow),
    archived: (prefix) =>
      host.store.trash
        .trashedNames(prefix)
        .flatMap(({ id }) => {
          const live = host.meta.get(id)
          if (live) return [liveRow(live)]
          const archived = host.store.trash.trashedSession(id)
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

async function act(host: LocalPortsHost, own: () => LocalPortsOwn, modules: () => Pick<SessionsModules, 'mail'>, caller: string, sessionId: string, action: 'stop' | 'delete'): Promise<ActOutcome> {
  const target = host.meta.get(sessionId)
  const named = { id: sessionId, name: target?.name ?? sessionId }
  if (action === 'delete') {
    const r = await own().archive.archive(sessionId)
    if (r.state === 'done') return { state: 'done', session: named }
    return r
  }
  if (!target) return { state: 'refused', text: host.localPortsTexts.notRunningHere }
  const address = modules().mail.view.addressOf(caller)
  if (address) modules().mail.view.stoppedBy(sessionId, address)
  own().inputs.interrupt(sessionId)
  return { state: 'done', session: named }
}

export function localApps(host: LocalPortsHost, own: () => LocalPortsOwn, modules: () => Pick<SessionsModules, 'apps'>): AppsPort {
  const access = (): MiniappAccess => requireService(own().apps.appAccess, NO_EXTERNAL_APPS)
  return {
    live: (caller) => own().apps.appsHub?.liveFor(caller) ?? null,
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
      const ref = self ? modules().apps.sessions.editableApp(own().access.cwdFor(self), app) : { refused: host.localPortsTexts.callerGoneLower }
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

