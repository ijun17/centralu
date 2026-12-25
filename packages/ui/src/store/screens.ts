import { appKeyOf, appPanelId, arrangePanels, gridSessionIds, sessionPanelId, type SessionSummary } from '@cc/core'
import { isOnScreen } from '../app/onscreen.js'
import type { AppState } from './state.js'
import type { Screen } from './navHistory.js'
import { isAssistantKind, reportKey } from '@cc/protocol/client'
import { gridAppViewKey, isApp, type ProjectMiniapp } from './appKeys.js'

export function rootAppOf(s: Pick<AppState, 'externalApps'>, projectId: string | null): ProjectMiniapp | undefined {
  return s.externalApps.find((a) => a.projectId === projectId && a.root === true)
}

export function projectScreenOf(
  s: Pick<AppState, 'view' | 'focusedSessionId' | 'focusedProjectId' | 'projects' | 'externalApps'>,
): string | null {
  const pid = s.view === 'focus' && !s.focusedSessionId ? s.focusedProjectId : null
  return pid && s.projects[pid] && !rootAppOf(s, pid) ? pid : null
}

export function openProjectOf(
  s: Pick<
    AppState,
    'view' | 'focusedSessionId' | 'focusedProjectId' | 'focusedApp' | 'projects' | 'sessions' | 'externalApps'
  >,
): string | null {
  if (s.view === 'app') {
    const pid = s.focusedApp?.projectId
    return pid && s.projects[pid] ? pid : null
  }
  if (!s.focusedSessionId) return projectScreenOf(s)
  if (s.view !== 'focus') return null
  const pid = s.sessions[s.focusedSessionId]?.projectId
  return pid && s.projects[pid] ? pid : null
}

export function evidenceProjectOf(s: Pick<AppState, 'focusedSessionId' | 'focusedProjectId' | 'sessions' | 'externalApps'>): string | null {
  const sess = s.focusedSessionId ? s.sessions[s.focusedSessionId] : null
  const pid = sess ? sess.projectId : s.focusedProjectId
  return rootAppOf(s, pid) ? null : pid
}

type Known = Pick<AppState, 'sessions' | 'assistantId'>

function assistantGroup({ sessions, assistantId }: Known, s: SessionSummary): 'current' | 'earlier' | null {
  if (s.projectId || s.appId || s.machine || isAssistantKind(s.kind) || !s.askedBy) return null
  const asker = sessions[s.askedBy]
  if (s.askedBy === assistantId || (asker && isAssistantKind(asker.kind) && !asker.machine)) return 'current'
  return asker ? null : 'earlier'
}

export function assistantSessions(known: Known): Record<'current' | 'earlier', SessionSummary[]> {
  const of = (group: 'current' | 'earlier') => Object.values(known.sessions).filter((s) => assistantGroup(known, s) === group)
  return { current: of('current'), earlier: of('earlier') }
}

export function assistantOnScreen(s: Known & Pick<AppState, 'view' | 'focusedSessionId'>): boolean {
  if (s.view === 'assistant') return true
  const open = s.view === 'focus' && s.focusedSessionId ? s.sessions[s.focusedSessionId] : undefined
  return !!open && assistantGroup(s, open) !== null
}

export function assistantPanelShown(s: Parameters<typeof assistantOnScreen>[0]): boolean {
  return assistantOnScreen(s) && Object.values(s.sessions).some((x) => assistantGroup(s, x) !== null)
}

export function newSessionProjectOf(
  s: Pick<
    AppState,
    'view' | 'focusedSessionId' | 'focusedProjectId' | 'focusedApp' | 'projects' | 'sessions' | 'externalApps'
  >,
): string | null {
  const known = (pid: string | null | undefined) => (pid && s.projects[pid] ? pid : null)
  return (
    openProjectOf(s) ??
    known(s.focusedSessionId ? s.sessions[s.focusedSessionId]?.projectId : null) ??
    known(s.focusedProjectId) ??
    Object.keys(s.projects)[0] ??
    null
  )
}

export function projectScreenSessions(
  s: Pick<
    AppState,
    'view' | 'focusedSessionId' | 'focusedProjectId' | 'projects' | 'sessions' | 'projectPanels' | 'externalApps'
  >,
): string[] {
  const pid = projectScreenOf(s)
  if (!pid) return []
  const sessions = Object.values(s.sessions).filter((x) => x.projectId === pid)
  const shown = new Set(
    arrangePanels(
      sessions.map((x) => sessionPanelId(x.id)),
      s.projectPanels[pid],
    ),
  )
  return sessions.filter((x) => shown.has(sessionPanelId(x.id))).map((x) => x.id)
}

export function sessionOnScreen(s: AppState, sessionId: string): boolean {
  return isOnScreen(s.view, sessionId, {
    focusedSessionId: s.focusedSessionId,
    assistantId: s.assistantId,
    gridSessions: gridSessionIds(s.gridPanels),
    projectScreen: projectScreenSessions(s),
  })
}

export function projectScreenAppKeys(
  s: Pick<
    AppState,
    'view' | 'focusedSessionId' | 'focusedProjectId' | 'projects' | 'externalApps' | 'projectPanels'
  >,
): string[] {
  const pid = projectScreenOf(s)
  if (!pid) return []
  const apps = s.externalApps.filter((a) => a.projectId === pid)
  const shown = new Set(
    arrangePanels(
      apps.map((a) => appPanelId(a.appId)),
      s.projectPanels[pid],
    ),
  )
  return apps.filter((a) => shown.has(appPanelId(a.appId))).map((a) => appKeyOf(pid, a.appId))
}

export function gridScreenAppKeys(s: Pick<AppState, 'view' | 'gridPanels' | 'externalApps'>): string[] {
  if (s.view !== 'grid') return []
  const listed = new Set(s.externalApps.map((a) => appKeyOf(a.projectId, a.appId)))
  return s.gridPanels.flatMap((p) =>
    p.kind === 'app' && listed.has(appKeyOf(p.projectId, p.appId, p.machine))
      ? [gridAppViewKey(p.projectId, p.appId)]
      : [],
  )
}

export function returnsToPanel(
  s: Pick<
    AppState,
    | 'view'
    | 'focusedApp'
    | 'focusedSessionId'
    | 'focusedProjectId'
    | 'projects'
    | 'externalApps'
    | 'projectPanels'
  >,
  key: string,
): boolean {
  if (
    s.view !== 'app' ||
    !s.focusedApp ||
    appKeyOf(s.focusedApp.projectId, s.focusedApp.appId) !== key
  )
    return false
  return projectScreenAppKeys({ ...s, view: 'focus' }).includes(key)
}

export function showsIntro(s: Pick<AppState, 'projects' | 'sessions' | 'introSeen'>): boolean {
  return Object.keys(s.projects).length === 0 && Object.keys(s.sessions).length === 0 && !s.introSeen
}

export function screenOf(
  s: Pick<
    AppState,
    | 'settingsOpen'
    | 'view'
    | 'openReportId'
    | 'focusedApp'
    | 'focusedSessionId'
    | 'focusedProjectId'
    | 'projects'
    | 'externalApps'
    | 'overlay'
    | 'viewerPath'
    | 'viewerProjectId'
    | 'viewerSessionId'
  >,
): Screen | null {
  if (s.settingsOpen) return { kind: 'settings' }
  const under = screenUnder(s)
  const o = s.overlay
  if (o?.kind === 'viewer' && s.viewerPath)
    return { kind: 'file', path: s.viewerPath, projectId: s.viewerProjectId ?? null, sessionId: s.viewerSessionId ?? null, under }
  if (o?.kind === 'git') {
    return {
      kind: 'git',
      sub: o.sub ?? 'changes',
      path: o.path ?? null,
      sha: o.sha ?? null,
      staged: o.staged ?? null,
      under,
    }
  }
  return under
}

function screenUnder(
  s: Pick<AppState, 'view' | 'openReportId' | 'focusedApp' | 'focusedSessionId' | 'focusedProjectId' | 'projects' | 'externalApps'>,
): Screen | null {
  switch (s.view) {
    case 'grid':
      return { kind: 'grid' }
    case 'report':
      return { kind: 'report', id: s.openReportId }
    case 'assistant':
      return { kind: 'assistant' }
    case 'app':
      return s.focusedApp
        ? {
            kind: 'app',
            projectId: s.focusedApp.projectId,
            appId: s.focusedApp.appId,
          }
        : null
    case 'focus': {
      if (s.focusedSessionId) return { kind: 'session', id: s.focusedSessionId }
      const pid = projectScreenOf(s)
      return pid ? { kind: 'project', id: pid } : null
    }
  }
}

export function screenExists(
  s: Pick<AppState, 'sessions' | 'projects' | 'externalApps' | 'reports'>,
  screen: Screen,
): boolean {
  switch (screen.kind) {
    case 'session':
      return !!s.sessions[screen.id]
    case 'project':
      return !!s.projects[screen.id]
    case 'app':
      return s.externalApps.some((a) => isApp(a, screen.projectId, screen.appId))
    case 'report':
      return screen.id === null || !s.reports || s.reports.some((r) => reportKey(r) === screen.id)
    default:
      return true
  }
}
