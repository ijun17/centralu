import { expect, vi } from 'vitest'
import type { NormalizedEvent, ProjectInfo, SessionInfo } from '@cc/protocol'
import { sessionLiveDefaults } from '@cc/protocol'
import type { Platform } from '@cc/platform/ports'
import type { ProjectMiniapp } from './appKeys.js'
import { missingAt } from './historyGap.js'
import { useStore, type ChatItem } from './store.js'

export async function trustedProject(via: typeof useStore | Pick<Platform, 'projects'>, path: string, machine?: string): Promise<ProjectInfo> {
  if ('projects' in via) {
    const p = await via.projects.add({ path, machine })
    await via.projects.setTrusted({ projectId: p.id, trusted: true })
    return { ...p, trusted: true }
  }
  const p = await via.getState().addProject(path, machine)
  await via.getState().setProjectTrusted(p.id, true)
  return { ...p, trusted: true }
}

export function sessionInfo(id: string, over: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id, projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: id, autoNamed: true,
    state: 'idle', lastSeq: 0, createdAt: 0,
    waitingSince: null, live: true, model: null, effort: null, verbosity: null, serviceTier: null, permissionPreset: 'ask',
    importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null,
    appId: null, ...sessionLiveDefaults(), ...over,
  }
}

export const delta = (sessionId: string, text: string) =>
  ({ sessionId, type: 'message_delta', role: 'assistant', text }) as NormalizedEvent

export const line = (i: ChatItem): string =>
  i.kind === 'tool' ? i.title : i.kind === 'image' ? (i.readable ? 'image' : 'no image') : i.kind === 'approval' ? i.summary : i.text

export function windowOf(id: string) {
  const s = useStore.getState()
  return { oldestSeq: s.held[id]?.[0]?.from ?? 0, more: !!missingAt(s, id, 'top'), gap: missingAt(s, id, 'gap'), loading: s.history[id]?.loading }
}

export async function readAll(id: string): Promise<string[]> {
  await vi.waitFor(() => expect(useStore.getState().history[id]).toBeDefined())
  for (let i = 0; i < 50 && (windowOf(id).more || windowOf(id).gap); i++) await useStore.getState().loadOlder(id, windowOf(id).gap && 'before')
  return useStore.getState().chat[id]!.map(line)
}

export function holdList(mock: Pick<Platform, 'sessions'>): { asked: Promise<void>; release: () => void } {
  const real = mock.sessions.list
  let release!: () => void
  let askedNow!: () => void
  const asked = new Promise<void>((r) => (askedNow = r))
  mock.sessions.list = async () => {
    mock.sessions.list = real
    const snapshot = await real()
    const held = new Promise<void>((r) => (release = r))
    askedNow()
    await held
    return snapshot
  }
  return { asked, release: () => release() }
}

export function appInfo(appId: string, over: Partial<ProjectMiniapp> = {}): ProjectMiniapp {
  return {
    appId, projectId: 'p1', dir: `/tmp/p1/.centralu/apps/${appId}`, name: `App ${appId}`, version: '0.1.0',
    description: null, home: 'home', trusted: true, status: 'stopped', error: null, warnings: [], ...over,
  }
}

export function resetStore() {
  useStore.setState({
    platform: null,
    connection: 'connecting',
    projects: {},
    machines: {},
    sessions: {},
    chat: {},
    drafts: {},
    keptDrafts: [],
    stickToBottom: {},
    searchTargets: {},
    workingSince: {},
    expandedDirs: {},
    showIgnored: true,
    markdownSource: false,
    sidebarHidden: false,
    over: null,
    foldedProjects: [],
    projectPanels: {},
    focusedSessionId: null,
    focusedProjectId: null,
    view: 'focus',
    history: {},
    heardAside: {},
    held: {},
    filling: {},
    askBefore: {},
    subagentSteps: {},
    foldOpen: {},
    resuming: {},
    startingSessions: {},
    wakeError: {},
    wakeLocked: {},
    raised: [],
    mail: null,
    mailOpen: null,
    settledHere: null,
    mailPeeks: {},
    replyDrafts: {},
    replyingTo: {},
    toast: null,
    approvalsInFlight: {},
    commandRuns: {},
    externalAppChanges: {},
    externalAppRunChanges: {},
    externalAppChangedBy: {},
    externalApps: [],
    unplacedMiniapps: [],
    trustAsk: null,
    toastAction: null,
    pinnedViews: [],
    focusedApp: null,
    reports: null,
    reportsAsked: false,
    reportsTrouble: null,
    openReportId: null,
    handedReport: null,
  })
}
