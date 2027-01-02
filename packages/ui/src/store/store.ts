import { create } from 'zustand'
import { isolatedListeners } from './isolated-listeners.js'
import { errorMessage } from '@cc/protocol/client'
import type {
  KnownTool,
  GridPanel,
  GridSpan,
  ToolName,
  ThemeFileEntry,
  AgentVersions,
  MachineInfo,
} from '@cc/protocol/client'
import { gridSessionIds, type ProjectArrangement } from '@cc/core'
import { defaultLayout } from './panelLayout.js'
import { preferenceActions, preferenceState } from './preferences.js'
import { closeLayer, EMPTY_NAV, sameScreen, visit } from './navHistory.js'
export { canStep } from './navHistory.js'
export { audienceShown, audienceText, foldable, isOpenCall, lastTurnRefusedModel, mailIdsIn, messagesToChat, type FoldFacts } from './transcript.js'
export type { ChatAttachment, ChatItem, NoticeLine } from './transcript.js'
import { type AppState, type InlineView, type PinnedView, type RaisedRow, type StoreSet } from './state.js'
export { EMPTY_DRAFT, EMPTY_REPLY } from './state.js'
import type { CommandRun } from './state/projects.js'
export type { CommandRun } from './state/projects.js'
export type { AppState, Draft, DraftSecret, InlineView, OwnDraft, PinnedView, ReplyDraft, SecretEntry } from './state.js'
import type { ProjectMiniapp } from './appKeys.js'
export { gridAppViewKey, isApp } from './appKeys.js'
import { rootAppOf, screenOf } from './screens.js'
export {
  evidencePanelStands,
  evidenceProjectOf,
  rootAppOf,
  gridScreenAppKeys,
  newSessionProjectOf,
  openProjectOf,
  projectScreenAppKeys,
  projectScreenOf,
  projectScreenSessions,
  returnsToPanel,
  screenExists,
} from './screens.js'
export { PENDING_EVENTS_MAX, PENDING_EVENTS_MAX_AGE_MS } from './sessionList.js'
import { appActions, inlineFrameKey, inlineFrames, type InlineFrame } from './apps.js'
export { inlineFrameShown, inlineViewsFromHistory, registerPinnedFrame } from './apps.js'
import { eventActions } from './events/index.js'
import { layoutActions } from './layout.js'
export {
  ASSISTANT_PANEL_DEFAULT,
  centerFloor,
  PANEL_DEFAULT,
  PANEL_MAX,
  PANEL_MIN,
  NARROW_BELOW,
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
} from './layout.js'
import { ASSISTANT_PANEL_DEFAULT, PANEL_DEFAULT, SIDEBAR_DEFAULT } from './layout.js'
import { navigationActions, navigating, reportActions, reportState } from './navigation.js'
import { assistantActions } from './assistant.js'
import { machineActions } from './machines.js'
import { updateActions } from './updates.js'
import { mailActions } from './mail.js'
export { appliedVersionsText } from './updates.js'
import { historyActions } from './history.js'
import { connectionActions, restoringWorkspace } from './connection.js'
import { projectActions } from './projects.js'
import { lifecycleActions } from './sessions/lifecycle.js'
import { processActions } from './sessions/process.js'
import { answerActions } from './sessions/answers.js'
export { inFlightKey, stillSending } from './sessions/answers.js'
import { handoffActions } from './sessions/handoff.js'
import { sendActions } from './sessions/send.js'
export { composerTarget, closedQuestionsText } from './sessions/send.js'
import { focusActions } from './sessions/focus.js'

export type { PanelTab } from './panelLayout.js'

export function registerInlineFrame(sessionId: string, callId: string, frame: InlineFrame): () => void {
  const key = inlineFrameKey(sessionId, callId)
  inlineFrames.set(key, frame)
  useStore.setState((s) => ({ inlineFramesVersion: s.inlineFramesVersion + 1 }))
  return () => {
    if (inlineFrames.get(key) !== frame) return
    inlineFrames.delete(key)
    useStore.setState((s) => ({ inlineFramesVersion: s.inlineFramesVersion + 1 }))
  }
}

export function useTextZoom(): number {
  return useStore((s) => s.prefs.textSize)
}

const NOTHING_REPLACED: AppState['replacing'] = {}

export function usageTools(s: AppState): ToolName[] {
  const out: ToolName[] = []
  const add = (t: ToolName | undefined) => {
    if (t && !out.includes(t)) out.push(t)
  }

  if (s.view === 'grid') {
    for (const id of gridSessionIds(s.gridPanels)) add(s.sessions[id]?.tool)
    return out
  }

  const session = s.focusedSessionId ? s.sessions[s.focusedSessionId] : undefined
  if (session) return [session.tool]
  add(s.focusedProjectId ? (s.projects[s.focusedProjectId]?.defaultTool ?? undefined) : undefined)
  return out
}

function stampToasts(set: StoreSet): StoreSet {
  return ((partial: Parameters<StoreSet>[0], replace?: boolean) =>
    (set as (p: unknown, r?: boolean) => void)((st: AppState) => {
      const next = typeof partial === 'function' ? partial(st) : partial
      if (!next || typeof next.toast !== 'string') return next
      return { ...next, toastAt: st.toastAt + 1, ...('toastAction' in next ? {} : { toastAction: null }) }
    }, replace)) as StoreSet
}

export const useStore = create<AppState>()(isolatedListeners((rawSet, get) => {
  const set = stampToasts(rawSet)
  return {
    platform: null,
    connection: 'connecting',
    workspaceReady: false,
    firstReadFailed: null,
    hostResyncs: 0,
    machineResyncs: {},
    projects: {},
    gitEpoch: {},
    sessions: {},
    tools: [] as KnownTool[],
    chat: {},
    drafts: {},
    keptDrafts: [],
    stickToBottom: {},
    scrollAnchor: {},
    searchTargets: {},
    workingSince: {},
    stopping: {},
    expandedDirs: {},
    showIgnored: true,
    markdownSource: false,
    focusedSessionId: null,
    focusedProjectId: null,
    newSessionFor: null,
    newSessionWorktree: false,
    newSessionBranch: '',
    newSessionDraft: '',
    worktreeProposals: [],
    mcpProposals: [] as { name: string; command: string; args: string[]; why?: string; at?: number }[],
    externalAppChanges: {},
    externalAppRunChanges: {},
    externalAppChangedBy: {},
    externalApps: [] as ProjectMiniapp[],
    unplacedMiniapps: [],
    appArrivals: [],
    appsSeen: {},
    themeFiles: [] as ThemeFileEntry[],
    skillProposals: [] as { name: string; content: string; why?: string; at?: number }[],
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
    panelOpen: true,
    panelLayout: defaultLayout(),
    view: 'focus' as AppState['view'],
    focusedApp: null as { projectId: string; appId: string } | null,
    nav: EMPTY_NAV,
    pinnedViews: [] as PinnedView[],
    inlineViews: {} as Record<string, Record<string, InlineView>>,
    inlineFramesVersion: 0,
    gridPanels: [] as GridPanel[],
    assistantId: null as string | null,
    replacing: NOTHING_REPLACED,
    assistantWaking: false,
    assistantTool: null as ToolName | null,
    introSeen: false,
    trustAsk: null as string | null,
    choosingFolder: null,
    panelSplit: 0.5,
    panelWidth: PANEL_DEFAULT,
    assistantPanelOpen: true,
    assistantPanelWidth: ASSISTANT_PANEL_DEFAULT,
    sidebarWidth: SIDEBAR_DEFAULT,
    sidebarHidden: false,
    over: null,
    foldedProjects: [],
    projectPanels: {} as Record<string, ProjectArrangement>,
    appSpans: {} as Record<string, GridSpan>,
    commandRuns: {} as Record<string, Record<string, CommandRun>>,
    overlay: null,
    inboxOpen: false,
    schedulesOpen: false,
    toast: null,
    toastAction: null,
    toastAt: 0,
    appFocused: true,
    completion: null as { sessionId: string; at: number } | null,
    raised: [] as RaisedRow[],
    viewerPath: null,
    viewerProjectId: null,
    viewerSessionId: null,
    paletteOpen: false,
    openLayers: 0,
    approvalsInFlight: {} as Record<string, true>,
    uploading: {} as Record<string, number>,
    settingsMenuRequest: null as { sessionId: string; at: number } | null,
    composerFocusFor: null,
    usageOpen: false,
    settingsOpen: false,
    update: null,
    hostRequests: [],
    hostRequestsHeard: 0,
    agentVersions: null,
    toolSetups: {},
    mail: null,
    mailOpen: null,
    settledHere: null,
    mailPeeks: {},
    replyDrafts: {},
    replyingTo: {},
    sleepPolicy: null,
    machines: {} as Record<string, MachineInfo>,
    programsHeard: 0,
    machineAgentVersions: {} as Record<string, AgentVersions>,
    settingsRequest: null as { category: string; at: number } | null,
    ...preferenceState(),
    ...reportState(),
    schedules: null,

    async loadSleepPolicy() {
      const platform = get().platform
      if (!platform) return
      try {
        set({ sleepPolicy: await platform.agents.sleepPolicy() })
      } catch {}
    },

    async setSleepAfter(afterMinutes) {
      const platform = get().platform
      if (!platform) return
      try {
        set({ sleepPolicy: await platform.agents.setSleepPolicy({ afterMinutes }) })
      } catch (e) {
        set({ toast: `Could not save that: ${errorMessage(e)}` })
      }
    },

    ...preferenceActions(set, get),
    ...connectionActions(set, get),
    ...eventActions(set, get),
    ...focusActions(set, get),
    ...historyActions(set, get),
    ...sendActions(set, get),
    ...answerActions(set, get),
    ...processActions(set, get),
    ...lifecycleActions(set, get),
    ...handoffActions(set, get),
    ...projectActions(set, get),
    ...appActions(set, get),
    ...updateActions(set, get),
    ...machineActions(set, get),
    ...mailActions(set, get),
    ...assistantActions(set, get),
    ...navigationActions(set, get),
    ...reportActions(set, get),
    ...layoutActions(set, get),
  }
}))

export function usableThemeFiles(s: {
  themeFiles: ThemeFileEntry[]
  lastGoodThemes: Record<string, ThemeFileEntry>
}): ThemeFileEntry[] {
  return s.themeFiles.map((f) => (f.broken ? (s.lastGoodThemes[f.id] ?? f) : f))
}

function recordScreen(next: AppState, prev: AppState): void {
  if (navigating || restoringWorkspace) return
  const now = screenOf(next)
  if (!now || sameScreen(now, screenOf(prev) ?? undefined)) return
  const closed = (prev.settingsOpen && !next.settingsOpen) || (prev.overlay !== null && next.overlay === null)
  const nav = closed ? closeLayer(next.nav, now) : visit(next.nav, now)
  if (nav !== next.nav) useStore.setState({ nav })
}

useStore.subscribe(recordScreen)

function miniappInPlaceOfItsProject(next: AppState): void {
  if (next.view !== 'focus' || next.focusedSessionId) return
  const root = rootAppOf(next, next.focusedProjectId)
  if (root) next.openApp(root.projectId, root.appId)
}

useStore.subscribe(miniappInPlaceOfItsProject)
