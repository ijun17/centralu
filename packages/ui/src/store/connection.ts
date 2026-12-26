import type { AppArrival } from '@cc/core'
import { errorMessage, DEFAULT_UI_PREFERENCES, parseUiPreferences, type SessionInfo } from '@cc/protocol/client'
import type {
  GridPanel,
  GridSpan,
  MachineInfo,
  ThemeFileEntry,
  KnownTool,
} from '@cc/protocol/client'
import {
  readNotifyPolicy,
  sanitizeArrangements,
  sanitizeGridPanels,
  sanitizeGridSpan,
  type SessionSummary,
} from '@cc/core'
import type { Platform, WorkspaceSnapshot } from '@cc/platform/ports'
import type { AppState, StoreGet, StoreSet } from './state.js'
import { sanitizeLayout } from './panelLayout.js'
import { EMPTY_NAV, sameScreen } from './navHistory.js'
import { isApp, splitListedMiniapps } from './appKeys.js'
import { screenOf, screenUnder, showsIntro } from './screens.js'
import {
  forgetSessions,
  mergeListedSince,
  replayPendingEvents,
  trackWorkingSince,
  watchLiveEvents,
} from './sessionList.js'
import { holdPinnedViews } from './apps.js'
import { noteMissed } from './missedRows.js'
import { machinesHoldingMirror, reloadCommandRuns } from './machines.js'
import { settleUnsureSends } from './sessions/unsureSends.js'
import { readProjectGit } from './projects.js'
import { rereadAll } from './events/rereads.js'
import { askAgain, RETRY_MS, retryLadder, retryUntilStopped, type RetrySteps } from './retry.js'
import { codeOf, plainReason } from './keepFilled.js'
import { framedOutput } from './events/framedOutput.js'

export let restoringWorkspace = false

let workspaceUnread = false

let recoveryGeneration = 0

const workspaceSave = {
  pending: null as WorkspaceSnapshot | null,
  sending: false,
  run: 0,
  steps: { at: 0 },
}

function resetWorkspaceSave(): void {
  workspaceSave.pending = null
  workspaceSave.sending = false
  workspaceSave.steps.at = 0
  workspaceSave.run++
}

async function flushWorkspace(get: () => AppState, set: StoreSet): Promise<void> {
  if (restoringWorkspace || workspaceSave.sending) return
  const platform = get().platform
  if (!platform || !workspaceSave.pending) return
  const run = ++workspaceSave.run
  const mine = () => workspaceSave.run === run
  const send = async (first: WorkspaceSnapshot): Promise<{ snap: WorkspaceSnapshot; stored: boolean }> => {
    const snap = workspaceSave.pending ?? first
    workspaceSave.sending = true
    try {
      await platform.workspace.save({ layout: snap })
      return { snap, stored: true }
    } catch (e) {
      if (workspaceSave.pending !== snap || get().connection !== 'connected') return { snap, stored: false }
      throw e
    } finally {
      if (mine()) workspaceSave.sending = false
    }
  }
  for (;;) {
    const start: WorkspaceSnapshot | null = workspaceSave.pending
    if (!start || !mine()) return
    const sent: Awaited<ReturnType<typeof send>> | null = await retryLadder(
      () => send(start),
      () => mine() && workspaceSave.pending !== null && !restoringWorkspace,
      undefined,
      () => {
        if (mine()) set({ toast: 'Could not save the window layout; it is tried again on the next change or reconnect' })
      },
      { steps: workspaceSave.steps },
    )
    if (!sent || !mine()) return
    if (workspaceSave.pending === sent.snap) {
      if (!sent.stored) return
      workspaceSave.pending = null
      workspaceSave.steps.at = 0
    }
  }
}

const subscriptions: (() => void)[] = []

export const storeSubscriptionCount = () => subscriptions.length

function detachAll(): void {
  for (const off of subscriptions.splice(0)) off()
}

export function goodThemes(
  prev: Record<string, ThemeFileEntry>,
  files: readonly ThemeFileEntry[],
): Record<string, ThemeFileEntry> {
  const next: Record<string, ThemeFileEntry> = {}
  for (const f of files) {
    const good = f.broken ? prev[f.id] : f
    if (good) next[f.id] = good
  }
  return next
}

function applyWorkspaceSnapshot(snap: WorkspaceSnapshot, get: () => AppState, set: StoreSet, screen: boolean): boolean {
  let screenBack = true
  const savedFolds = (snap as { foldedProjects?: unknown }).foldedProjects
  if (Array.isArray(savedFolds)) {
    set({ foldedProjects: savedFolds.filter((id): id is string => typeof id === 'string') })
  }
  set({ projectPanels: sanitizeArrangements((snap as { projectPanels?: unknown }).projectPanels) })
  const savedSeen = (snap as { appsSeen?: unknown }).appsSeen
  if (savedSeen && typeof savedSeen === 'object' && !Array.isArray(savedSeen)) {
    const seen: Record<string, string[]> = { ...get().appsSeen }
    for (const [pid, keys] of Object.entries(savedSeen)) {
      if (Array.isArray(keys)) seen[pid] = [...new Set([...(seen[pid] ?? []), ...keys.filter((k): k is string => typeof k === 'string')])].sort()
    }
    set({ appsSeen: seen })
  }
  const savedArrivals = (snap as { appArrivals?: unknown }).appArrivals
  if (Array.isArray(savedArrivals)) {
    const ok = savedArrivals
      .filter(
        (a): a is Omit<AppArrival, 'at'> & { at?: unknown } =>
          !!a && typeof a === 'object' && typeof a.key === 'string' && typeof a.projectId === 'string' && typeof a.appId === 'string' && typeof a.title === 'string' && Array.isArray(a.asks),
      )
      .map((a): AppArrival => ({ ...a, at: typeof a.at === 'number' && Number.isFinite(a.at) ? a.at : Date.now() }))
    const held = new Set(get().appArrivals.map((a) => a.key))
    set({ appArrivals: [...get().appArrivals, ...ok.filter((a) => !held.has(a.key))] })
  }
  const savedSpans = (snap as { appSpans?: unknown }).appSpans
  if (savedSpans && typeof savedSpans === 'object' && !Array.isArray(savedSpans)) {
    const spans: Record<string, GridSpan> = {}
    for (const [key, raw] of Object.entries(savedSpans)) {
      const span = sanitizeGridSpan(raw)
      if (span) spans[key] = span
    }
    set({ appSpans: spans })
  }
  if (screen && snap.focusedSessionId && get().sessions[snap.focusedSessionId]) {
    get().focusSession(snap.focusedSessionId, { reveal: false })
  }
  const sessionGone = screen && !!snap.focusedSessionId && !get().sessions[snap.focusedSessionId]
  if ((snap as { introSeen?: boolean }).introSeen === true) set({ introSeen: true })
  const savedView = screen ? (snap as { view?: unknown }).view : undefined
  if (sessionGone && savedView !== 'grid' && savedView !== 'report' && savedView !== 'assistant' && savedView !== 'orchestrator' && savedView !== 'app') screenBack = false
  if (savedView === 'grid') set({ view: 'grid' })
  else if (savedView === 'report') get().openReport(null)
  else if (savedView === 'assistant' || savedView === 'orchestrator') void get().openAssistant()
  else if (savedView === 'app') {
    const app = get().externalApps.find((a) => isApp(a, snap.focusedApp?.projectId, snap.focusedApp?.appId ?? ''))
    if (app) get().openApp(app.projectId, app.appId)
    else screenBack = false
  }
  if (typeof snap.panelOpen === 'boolean') set({ panelOpen: snap.panelOpen })
  const savedLayout = (snap as { panelLayout?: unknown }).panelLayout
  if (savedLayout != null) {
    set({ panelLayout: sanitizeLayout(savedLayout) })
    const savedSplit = (snap as { panelSplit?: unknown }).panelSplit
    if (typeof savedSplit === 'number' && Number.isFinite(savedSplit)) {
      get().setPanelSplit(savedSplit)
    }
  }
  if (typeof snap.panelWidth === 'number') get().setPanelWidth(snap.panelWidth)
  if (typeof snap.assistantPanelOpen === 'boolean') set({ assistantPanelOpen: snap.assistantPanelOpen })
  if (typeof snap.assistantPanelWidth === 'number') get().setAssistantPanelWidth(snap.assistantPanelWidth)
  if (typeof snap.sidebarWidth === 'number') get().setSidebarWidth(snap.sidebarWidth)
  if (typeof snap.sidebarHidden === 'boolean') set({ sidebarHidden: snap.sidebarHidden })
  const savedPolicy = (snap as { notifyPolicy?: unknown }).notifyPolicy
  if (savedPolicy != null && get().prefs.notifyPolicy === undefined) set((s) => ({ prefs: { ...s.prefs, notifyPolicy: readNotifyPolicy(savedPolicy) } }))
  const savedIgnored = (snap as { showIgnored?: boolean }).showIgnored
  if (typeof savedIgnored === 'boolean') set({ showIgnored: savedIgnored })
  if (typeof snap.markdownSource === 'boolean') set({ markdownSource: snap.markdownSource })
  return screenBack
}

let workspaceReadRun = 0
const workspaceReadSteps: RetrySteps = { at: 0 }
let workspaceReading = false

async function readWorkspaceAgain(get: () => AppState, set: StoreSet, afterFailure = false): Promise<void> {
  const platform = get().platform
  if (!workspaceUnread || !platform || workspaceReading) return
  const run = ++workspaceReadRun
  const current = () => run === workspaceReadRun && workspaceUnread
  let gaveUp = false
  await retryLadder(
    async () => {
      workspaceReading = true
      try {
        const snap = await platform.workspace.load()
        if (!current()) return
        restoringWorkspace = true
        try {
          if (snap) applyWorkspaceSnapshot(snap, get, set, false)
        } finally {
          restoringWorkspace = false
        }
        workspaceUnread = false
        workspaceReadSteps.at = 0
      } finally {
        if (run === workspaceReadRun) workspaceReading = false
      }
    },
    current,
    undefined,
    () => (gaveUp = true),
    { steps: workspaceReadSteps, afterFailure },
  )
  if (!gaveUp || !current()) return
  workspaceUnread = false
  set({ toast: `Could not read the window layout after ${RETRY_MS.length + 1} tries; the one on screen is saved in its place` })
  get().saveWorkspace()
}

type Coded = Error & { code?: string }

async function readFirstLists(platform: Platform, set: StoreSet, get: StoreGet): Promise<void> {
  detachAll()
  resetWorkspaceSave()
  workspaceReadRun++
  workspaceReadSteps.at = 0
  workspaceReading = true
  workspaceUnread = true
  set({ platform })
  let firstReading = !get().workspaceReady
  subscriptions.push(
    platform.events.subscribe(framedOutput((e, id) => get().dispatchEvent(e, id), (run) => requestAnimationFrame(run))),
    platform.events.onConnectionChange((connection) => {
      const was = get().connection
      const resync = connection === 'resync_required'
      if (resync) {
        set((s) => ({ connection: 'connected', hostResyncs: s.hostResyncs + 1, ...noteMissed(s, Object.keys(s.sessions)) }))
        reloadCommandRuns(get)
      }
      else set(connection === 'connected' ? { connection } : { connection, toolSetups: {} })
      if (!firstReading && !get().workspaceReady) {
        if (connection !== 'connected') return
        if (get().reportsAsked) void get().refreshReports()
        return askAgain()
      }
      if ((connection === 'connected' || resync) && was !== 'connected' && !firstReading) {
        workspaceSave.steps.at = 0
        void flushWorkspace(get, set)
        void get().checkAgentVersions(false)
        void get().loadMail()
        get().peekFailedMail()
        askAgain()
        if (!resync) void get().recoverAfterReconnect()
      }
      if (resync && !firstReading) void get().recoverAfterReconnect(true)
    }),
    platform.events.onTerminalExit((e) => {
      set((s) => {
        for (const [pid, runs] of Object.entries(s.commandRuns)) {
          for (const [cmd, r] of Object.entries(runs)) {
            if (r.runId !== e.terminalId || !r.running) continue
            return {
              commandRuns: {
                ...s.commandRuns,
                [pid]: { ...runs, [cmd]: { ...r, running: false, exitCode: e.exitCode, endedAt: Date.now() } },
              },
            }
          }
        }
        return {}
      })
    }),
  )

  const asked = get().sessions
  const askedMachines = get().machines
  const screenAtStart = (get().workspaceReady && screenUnder(get())) || undefined
  const watch = watchLiveEvents()
  const unread: string[] = []
  const unlessLost = (e: Coded) => {
    if (e.code === 'connection_lost') throw e
    return e
  }
  const orEmpty =
    <T>(what: string, empty: T) =>
    (e: Coded): T => {
      unlessLost(e)
      unread.push(what)
      return empty
    }
  const [projects, sessions, gridPanels, tools, prefs, miniapps, themeFiles, machines, layout] =
    await Promise.all([
      platform.projects.list({ withoutGit: true }),
      platform.sessions.list(),
      platform.grid
        .get({ tagged: true })
        .then(sanitizeGridPanels)
        .catch(orEmpty('the grid layout', [] as GridPanel[])),
      platform.agents
        .known()
        .catch((e: Coded) => {
          unlessLost(e)
          return platform.agents.detect().catch(orEmpty('the agent CLIs', [] as KnownTool[]))
        }),
      platform.prefs
        .get()
        .then(parseUiPreferences, orEmpty('the screen settings', DEFAULT_UI_PREFERENCES)),
      platform.apps.list().then(splitListedMiniapps).catch(orEmpty('the mini app list', splitListedMiniapps([]))),
      platform.themes.list().catch(orEmpty('the theme files', [] as ThemeFileEntry[])),
      platform.machines.list().catch(orEmpty('the linked machines', [] as MachineInfo[])),
      platform.workspace.load().then(
        (snap) => ({ snap }),
        (failure: Coded) => ({ failure: unlessLost(failure) }),
      ),
    ])
      .finally(() => {
        firstReading = false
        watch.stop()
      })
      .catch((e: unknown) => {
        workspaceReading = false
        throw e
      })
  set((st) => {
    const { sessions: known } = mergeListedSince(asked, st.sessions, sessions, watch.touched)
    return {
      projects: Object.fromEntries(projects.map((p) => [p.id, p])),
      sessions: known,
      workingSince: trackWorkingSince(st.workingSince, known, Date.now()),
      gridPanels,
      tools,
      prefs,
      ...miniapps,
      themeFiles,
      lastGoodThemes: goodThemes(st.lastGoodThemes, themeFiles),
      machines: {
        ...Object.fromEntries(machines.map((m) => [m.id, m])),
        ...Object.fromEntries(Object.entries(st.machines).filter(([id, m]) => m !== askedMachines[id])),
      },
      connection: 'connected',
    }
  })

  if (unread.length)
    set({ toast: `Could not read ${unread.join(', ')}; shown empty or as defaults until read again` })

  replayPendingEvents(get)
  get().pruneFoldedGroups()
  for (const id of machinesHoldingMirror(get())) void get().recoverMachine(id)

  void get().refreshMcpProposals(true)
  void get().refreshHostRequests()
  void get().refreshSkillProposals(true)

  void get().checkUpdate(false)
  void get().checkAgentVersions(false)
  void get().loadMail()

  const screenNow = screenUnder(get())
  const opened = screenNow !== null && !sameScreen(screenNow, screenAtStart)
  restoringWorkspace = true
  let screenLost = false
  try {
    if ('failure' in layout) throw layout.failure
    workspaceUnread = false
    if (layout.snap) screenLost = !applyWorkspaceSnapshot(layout.snap, get, set, !opened)
  } catch (e) {
    screenLost = screenOf(get()) === null && !showsIntro(get())
    workspaceReading = false
    workspaceUnread = true
    set({ toast: `Could not read the window layout (${errorMessage(e)}); it is shown as the defaults, and not saved over until it is read again` })
    void readWorkspaceAgain(get, set, true)
  } finally {
    restoringWorkspace = false
    workspaceReading = false
  }
  if (screenLost) void get().openAssistant()
  else if (opened) get().saveWorkspace()
  const restored = screenOf(get())
  set({ nav: restored ? { entries: [restored], index: 0 } : EMPTY_NAV, workspaceReady: true, firstReadFailed: null })
  for (const p of projects) if (p.gitUnread) void readProjectGit(p.id, set, get)
}

let attachRun = 0

type ConnectionActions = Pick<AppState, 'attach' | 'saveWorkspace' | 'recoverAfterReconnect'>

export const connectionActions = (set: StoreSet, get: StoreGet): ConnectionActions => ({
  async attach(platform) {
    const run = ++attachRun
    const current = () => run === attachRun
    await retryUntilStopped(() => readFirstLists(platform, set, get), current, {
      asks: () => set({ firstReadFailed: null }),
      failed: (e, inARow) => {
        if (current() && (inARow > 1 || codeOf(e) === 'timeout')) set({ firstReadFailed: plainReason(e) ?? errorMessage(e) })
      },
    }).done
  },

  saveWorkspace() {
    if (restoringWorkspace || workspaceUnread) return
    const s = get()
    if (!s.platform) return
    workspaceSave.pending = {
      focusedSessionId: s.focusedSessionId,
      view: s.view,
      focusedApp: s.focusedApp,
      appsSeen: s.appsSeen,
      appArrivals: s.appArrivals,
      panelOpen: s.panelOpen,
      panelLayout: s.panelLayout,
      panelSplit: s.panelSplit,
      panelWidth: s.panelWidth,
      assistantPanelOpen: s.assistantPanelOpen,
      assistantPanelWidth: s.assistantPanelWidth,
      sidebarWidth: s.sidebarWidth,
      sidebarHidden: s.sidebarHidden,
      foldedProjects: s.foldedProjects,
      projectPanels: s.projectPanels,
      appSpans: s.appSpans,
      showIgnored: s.showIgnored,
      markdownSource: s.markdownSource,
      introSeen: s.introSeen,
    } as never
    void flushWorkspace(get, set)
  },

  async recoverAfterReconnect(resync = false) {
    const s = get()
    if (!s.platform) return
    void readWorkspaceAgain(get, set)
    void get().checkUpdate(false)
    void settleUnsureSends(get, set)
    const machinesRead = rereadAll(get, set)
    void holdPinnedViews(get, set)

    const platform = s.platform
    const generation = ++recoveryGeneration

    let asked: Record<string, SessionSummary> = {}
    const watch = watchLiveEvents()
    let listed: SessionInfo[] | null
    try {
      listed = await retryLadder(
        () => {
          asked = get().sessions
          watch.touched.clear()
          return platform.sessions.list()
        },
        () => generation === recoveryGeneration && get().platform === platform && get().connection === 'connected',
        undefined,
        () => {
          if (generation === recoveryGeneration && get().platform === platform) {
            set({ toast: 'Could not catch up after reconnecting: the session list may be out of date until the next reconnect' })
          }
        },
      )
    } finally {
      watch.stop()
    }
    if (!listed) return

    set((st) => {
      const { sessions, gone } = mergeListedSince(asked, st.sessions, listed, watch.touched)
      return {
        sessions,
        ...forgetSessions(st, gone),
        workingSince: trackWorkingSince(st.workingSince, sessions, Date.now()),
      }
    })
    replayPendingEvents(get)
    get().pruneFoldedGroups()
    void machinesRead.then(() => {
      for (const id of machinesHoldingMirror(get())) void get().recoverMachine(id)
    })

    const focused = get().focusedSessionId
    if (resync) {
      const holding = new Set(Object.keys(get().chat))
      if (focused) holding.add(focused)
      for (const id of holding) if (get().sessions[id]) void get().loadHistory(id, { rowsChanged: true })
    }
  },
})
