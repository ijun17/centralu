import { errorMessage, reportKey, type ReportEntry } from '@cc/protocol/client'
import type { AppState, StoreGet, StoreSet } from './state.js'
import { step, type Screen } from './navHistory.js'
import { screenExists } from './screens.js'
import { unknownMethod } from './unknownMethod.js'

const REPORT_GONE = 'This report is gone'

export let navigating = false

function navigate(get: () => AppState, set: (partial: Partial<AppState>) => void, dir: -1 | 1): void {
  const st = get()
  const { history, screen } = step(st.nav, dir, (x) => screenExists(st, x))
  navigating = true
  try {
    if (history !== st.nav) set({ nav: history })
    if (!screen) return
    if (screen.kind === 'settings') {
      st.toggleSettings(true)
      return
    }
    if (get().settingsOpen) st.toggleSettings(false)
    if (screen.kind === 'file' || screen.kind === 'git') {
      if (screen.under) show(st, screen.under)
      if (screen.kind === 'file') st.openFile(screen.path, screen.projectId, screen.sessionId)
      else if (screen.sub === 'history' && screen.sha) st.openCommit(screen.sha)
      else if (screen.sub === 'branches') st.openBranches()
      else st.openGit(screen.path ?? undefined, screen.staged ?? undefined)
      return
    }
    if (get().overlay) st.closeOverlay()
    show(st, screen)
  } finally {
    navigating = false
  }
}

function show(st: AppState, screen: Screen): void {
  switch (screen.kind) {
    case 'session':
      st.focusSession(screen.id)
      break
    case 'project':
      st.focusProject(screen.id)
      break
    case 'app':
      st.openApp(screen.projectId, screen.appId)
      break
    case 'grid':
    case 'assistant':
      st.setView(screen.kind)
      break
    case 'report':
      st.openReport(screen.id)
      break
  }
}

type NavigationActions = Pick<AppState, 'focusProject' | 'setView' | 'goBack' | 'goForward'>

export const navigationActions = (set: StoreSet, get: StoreGet): NavigationActions => ({
  focusProject(id) {
    set(() => ({
      focusedProjectId: id,
      focusedSessionId: null,
      view: 'focus',
      viewerPath: null,
      viewerProjectId: null,
      viewerSessionId: null,
      overlay: null,
    }))
    get().saveWorkspace()
  },

  setView(view) {
    set({ view, introSeen: true, overlay: null })
    get().saveWorkspace()
  },

  goBack() {
    navigate(get, set, -1)
  },

  goForward() {
    navigate(get, set, 1)
  },
})

export function reportOpen({ reports, openReportId, handedReport }: Pick<AppState, 'reports' | 'openReportId' | 'handedReport'>): ReportEntry | undefined {
  const listed = reports?.find((r) => reportKey(r) === openReportId)
  const handed = handedReport && reportKey(handedReport) === openReportId ? handedReport : undefined
  return listed && handed && handed.modifiedAt > listed.modifiedAt ? handed : (listed ?? handed)
}

export const reportState = (): Pick<AppState, 'reports' | 'reportsAsked' | 'reportsTrouble' | 'openReportId' | 'handedReport'> => ({
  reports: null,
  reportsAsked: false,
  reportsTrouble: null,
  openReportId: null,
  handedReport: null,
})

type ReportActions = Pick<AppState, 'refreshReports' | 'openReport' | 'removeReport' | 'openReportInBrowser'>

function answersInOrder(): () => () => boolean {
  let asked = 0
  let answered = 0
  return () => {
    const turn = ++asked
    return () => {
      if (turn < answered) return true
      answered = turn
      return false
    }
  }
}

export const reportActions = (set: StoreSet, get: StoreGet, ask = answersInOrder()): ReportActions => ({
  async refreshReports() {
    const { platform, handedReport } = get()
    if (!platform) return
    const overtaken = ask()
    try {
      const reports = await platform.reports.list()
      if (overtaken()) return
      set((s) => {
        const handedSince = s.handedReport === handedReport ? null : s.handedReport
        const listed = reportOpen({ reports, openReportId: s.openReportId, handedReport: handedSince })
        const open = reportOpen(s)
        const held = !listed && open?.machine && s.machines[open.machine] ? open : undefined
        return { reports, reportsTrouble: null, handedReport: held ?? handedSince, openReportId: listed || held ? s.openReportId : null }
      })
    } catch (e) {
      if (overtaken()) return
      set({ reportsTrouble: unknownMethod(e) ? 'Update Centralu to see reports' : `Could not load the reports: ${errorMessage(e)}` })
    }
  },

  openReport(id, handed) {
    set({ view: 'report', openReportId: id, handedReport: handed ?? null, reportsAsked: true, introSeen: true, overlay: null })
    get().saveWorkspace()
    if (!reportOpen(get())) void get().refreshReports()
  },

  async removeReport(id) {
    const platform = get().platform
    if (!platform) return 'Not connected'
    try {
      const done = await platform.desktopFiles.removeReport(id)
      if (!done.supported) return done.reason ?? 'Not supported here'
    } catch (e) {
      if (errorMessage(e) !== REPORT_GONE) return errorMessage(e)
    }
    set((s) => ({
      reports: s.reports?.filter((r) => reportKey(r) !== id) ?? null,
      openReportId: s.openReportId === id ? null : s.openReportId,
      handedReport: null,
    }))
    if (get().reports === null) void get().refreshReports()
    return null
  },

  async openReportInBrowser(id) {
    const platform = get().platform
    if (!platform) return
    try {
      const done = await platform.desktopFiles.openReport(id)
      if (!done.supported) set({ toast: done.reason ?? 'This report cannot be opened here' })
    } catch (e) {
      set({ toast: `Could not open the report: ${errorMessage(e)}` })
    }
  },
})
