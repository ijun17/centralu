import { errorMessage, type GridPanel } from '@cc/protocol/client'
import { appKeyOf, gridPanelKey, sanitizeGridPanels, withPanelSpan } from '@cc/core'
import type { AppState, Overlay, StoreGet, StoreSet } from './state.js'
import { activateTab } from './panelLayout.js'
import { FOLDED_GROUPS_MAX, deadFoldKeys, sameKeys } from './foldGroups.js'
import { gridAppViewKey } from './appKeys.js'
import { omitKey } from './patch.js'
import { coalescedRead } from './single-flight.js'
import { computeInbox } from './inbox.js'
import { blockProjectIds, machineNameOf } from './names.js'
import { evidencePanelStands } from './screens.js'
import { assistantPanelShown } from './assistant-sessions.js'
import { textZoom } from '../app/textZoom.js'

const nextPick = (o: Overlay): number => (o?.kind === 'git' ? o.pick : 0) + 1

export const PANEL_MIN = 260
export const PANEL_MAX = 900
export const PANEL_DEFAULT = 340
export const ASSISTANT_PANEL_DEFAULT = 300

export const SIDEBAR_MIN = 180
export const SIDEBAR_MAX = 480
export const SIDEBAR_DEFAULT = 240

export const NARROW_BELOW = 600

const narrowWindow = (): boolean => typeof window !== 'undefined' && window.innerWidth < NARROW_BELOW

const CENTER_MIN = 360

const CENTER_FLOOR = 300

export const centerFloor = (zoom: number): string => `min(${CENTER_FLOOR / zoom}px, 100% - ${SIDEBAR_MIN / zoom}px)`

function fitWidth(px: number, minReal: number, max: number, otherLane: number, zoom = 1): number {
  const winW = (typeof window === 'undefined' ? 1280 : window.innerWidth) / zoom
  const available = winW - otherLane - CENTER_MIN / zoom
  return Math.min(max, Math.max(Math.round(minReal / zoom), Math.round(Math.min(px, available))))
}

let foldSaveSeq = 0

let gridWrites = 0

function dismissLeft(get: StoreGet, panels: readonly GridPanel[]): void {
  const kept = new Set(panels.map(gridPanelKey))
  for (const p of get().gridPanels) {
    if (p.kind === 'app' && !kept.has(gridPanelKey(p))) void get().dismissPinnedView(gridAppViewKey(p.projectId, p.appId))
  }
}

type LayoutActions = Pick<
  AppState,
  | 'setAppFocused'
  | 'takeRaised'
  | 'togglePanel'
  | 'toggleSidebar'
  | 'closeOver'
  | 'setPanelTab'
  | 'setPanelLayout'
  | 'setPanelWidth'
  | 'setAssistantPanelWidth'
  | 'setPanelSplit'
  | 'setSidebarWidth'
  | 'openFile'
  | 'revealFile'
  | 'openGit'
  | 'openCommit'
  | 'openBranches'
  | 'closeOverlay'
  | 'toggleInbox'
  | 'toggleSchedules'
  | 'togglePalette'
  | 'askComposerFocus'
  | 'toggleUsage'
  | 'toggleSettings'
  | 'openSettingsAt'
  | 'requestSettingsMenu'
  | 'setStickToBottom'
  | 'setScrollAnchor'
  | 'toggleDir'
  | 'setShowIgnored'
  | 'setMarkdownSource'
  | 'toggleProjectFold'
  | 'setGroupsFolded'
  | 'pruneFoldedGroups'
  | 'foldOtherProjects'
  | 'arrangeProject'
  | 'setAppSpan'
  | 'setGridPanelSpan'
  | 'setGridPanels'
  | 'refreshGrid'
  | 'setToast'
>

export const layoutActions = (set: StoreSet, get: StoreGet): LayoutActions => ({
  setAppFocused(focused) {
    const returning = focused && !get().appFocused
    set({ appFocused: focused })
    if (returning) for (const id of Object.keys(get().projects)) get().refreshProjectGit(id)
    if (returning) void get().checkAgentVersions(false)
  },

  takeRaised() {
    const { raised } = get()
    if (raised.length === 0) return raised
    set({ raised: [] })
    const listed = new Set([...computeInbox(get()).map((it) => it.id), ...(get().mail?.waiting ?? []).map((m) => m.id)])
    return raised.filter((r) => listed.has(r.id))
  },

  togglePanel(open) {
    if (narrowWindow())
      return set((s) => {
        const panel = assistantPanelShown(s) ? 'assistant-sessions' : 'evidence'
        return { over: (open ?? s.over !== panel) ? panel : null }
      })
    set((s) => (assistantPanelShown(s) ? { assistantPanelOpen: open ?? !s.assistantPanelOpen } : { panelOpen: open ?? !s.panelOpen }))
    get().saveWorkspace()
  },

  toggleSidebar() {
    if (narrowWindow()) return set((s) => ({ over: s.over === 'sidebar' ? null : 'sidebar' }))
    set((s) => ({ sidebarHidden: !s.sidebarHidden }))
    get().saveWorkspace()
  },

  closeOver() {
    set({ over: null })
  },

  setPanelTab(tab) {
    set((s) => ({ panelLayout: activateTab(s.panelLayout, tab), panelOpen: true, ...(narrowWindow() ? { over: 'evidence' as const } : {}) }))
    get().saveWorkspace()
  },

  setPanelLayout(panelLayout) {
    set({ panelLayout })
    get().saveWorkspace()
  },

  setPanelWidth(px) {
    const s = get()
    set({ panelWidth: fitWidth(px, PANEL_MIN, PANEL_MAX, s.sidebarWidth, textZoom()) })
    get().saveWorkspace()
  },

  setAssistantPanelWidth(px) {
    const s = get()
    set({ assistantPanelWidth: fitWidth(px, PANEL_MIN, PANEL_MAX, s.sidebarWidth, textZoom()) })
    get().saveWorkspace()
  },

  setPanelSplit(share) {
    const clamped = Math.min(0.85, Math.max(0.15, share))
    if (clamped === get().panelSplit) return
    set({ panelSplit: clamped })
    get().saveWorkspace()
  },

  setSidebarWidth(px) {
    const s = get()
    const [open, width] = assistantPanelShown(s) ? [s.assistantPanelOpen, s.assistantPanelWidth] : [s.panelOpen, s.panelWidth]
    const panel = open ? width : 32
    set({ sidebarWidth: fitWidth(px, SIDEBAR_MIN, SIDEBAR_MAX, panel, textZoom()) })
    get().saveWorkspace()
  },

  openFile(path, projectId, sessionId) {
    set({ viewerPath: path, viewerProjectId: projectId ?? null, viewerSessionId: sessionId ?? null, overlay: { kind: 'viewer' } })
  },

  async revealFile(path, from, sessionId) {
    const s = get()
    const projectId = from ?? (s.focusedSessionId ? s.sessions[s.focusedSessionId]?.projectId : null)
    if (!projectId || !s.platform) return
    const machine = s.projects[projectId]?.machine
    if (machine) {
      set({ toast: `${path} is on ${machineNameOf(s.machines, machine)}, not on this computer` })
      return
    }
    try {
      const res = await s.platform.desktopFiles.reveal(projectId, path, sessionId ?? undefined)
      if (!res.supported) set({ toast: res.reason ?? 'Showing files is not available here' })
    } catch (e) {
      set({ toast: `Could not show ${path}: ${errorMessage(e)}` })
    }
  },

  openGit(path, staged) {
    set((s) => ({ overlay: { kind: 'git', path: path ?? null, staged, sub: 'changes', pick: nextPick(s.overlay) } }))
    if (!path && evidencePanelStands(get())) get().setPanelTab('git')
  },

  openCommit(sha) {
    set((s) => ({ overlay: { kind: 'git', sha, sub: 'history', pick: nextPick(s.overlay) } }))
  },

  openBranches() {
    set((s) => ({ overlay: { kind: 'git', sub: 'branches', pick: nextPick(s.overlay) } }))
  },

  closeOverlay() {
    set({ overlay: null })
  },

  toggleInbox(open) {
    set((s) => ({ inboxOpen: open ?? !s.inboxOpen }))
  },

  toggleSchedules(open) {
    const opens = open ?? !get().schedulesOpen
    set(opens ? { schedulesOpen: true, inboxOpen: false } : { schedulesOpen: false })
  },

  togglePalette(open) {
    set((s) => ({ paletteOpen: open ?? !s.paletteOpen }))
  },

  askComposerFocus(sessionId, caret) {
    set({ composerFocusFor: sessionId === null ? null : { sessionId, caret } })
  },

  toggleUsage(open) {
    set((s) => ({ usageOpen: open ?? !s.usageOpen }))
  },

  toggleSettings(open) {
    set((s) => ({ settingsOpen: open ?? !s.settingsOpen }))
  },

  openSettingsAt(category) {
    set({ settingsOpen: true, settingsRequest: { category, at: Date.now() } })
  },

  requestSettingsMenu(sessionId) {
    set({ settingsMenuRequest: { sessionId, at: Date.now() } })
  },

  setStickToBottom(sessionId, sticking) {
    set((s) => {
      if ((s.stickToBottom[sessionId] ?? true) === sticking) return s
      if (sticking) return { stickToBottom: omitKey(s.stickToBottom, sessionId) }
      return { stickToBottom: { ...s.stickToBottom, [sessionId]: false } }
    })
  },

  setScrollAnchor(sessionId, anchor) {
    set((s) => {
      if (!anchor) {
        if (!(sessionId in s.scrollAnchor)) return {}
        return { scrollAnchor: omitKey(s.scrollAnchor, sessionId) }
      }
      const cur = s.scrollAnchor[sessionId]
      if (cur && cur.seq === anchor.seq && cur.offset === anchor.offset) return {}
      return { scrollAnchor: { ...s.scrollAnchor, [sessionId]: anchor } }
    })
  },

  toggleDir(projectId, path) {
    set((s) => {
      const cur = s.expandedDirs[projectId] ?? []
      const next = cur.includes(path) ? cur.filter((p) => p !== path) : [...cur, path]
      return { expandedDirs: { ...s.expandedDirs, [projectId]: next } }
    })
  },

  setShowIgnored(show) {
    set({ showIgnored: show })
    get().saveWorkspace()
  },

  setMarkdownSource(source) {
    set({ markdownSource: source })
    get().saveWorkspace()
  },

  toggleProjectFold(projectId) {
    set((s) => ({
      foldedProjects: s.foldedProjects.includes(projectId)
        ? s.foldedProjects.filter((id) => id !== projectId)
        : [...s.foldedProjects, projectId],
    }))
    get().saveWorkspace()
  },

  setGroupsFolded(keys, folded) {
    const before = get().prefs.foldedGroups
    const next = folded
      ? [...before, ...keys.filter((k, i) => !before.includes(k) && keys.indexOf(k) === i)].slice(-FOLDED_GROUPS_MAX)
      : before.filter((k) => !keys.includes(k))
    if (sameKeys(next, before)) return
    set((s) => ({ prefs: { ...s.prefs, foldedGroups: next } }))
    const platform = get().platform
    if (!platform) return
    const mine = ++foldSaveSeq
    platform.prefs.set({ patch: { foldedGroups: next } }).catch((e: unknown) => {
      if (mine === foldSaveSeq && sameKeys(get().prefs.foldedGroups, next)) {
        set((s) => ({ prefs: { ...s.prefs, foldedGroups: before } }))
      }
      set({ toast: `Could not save that: ${errorMessage(e)}` })
    })
  },

  pruneFoldedGroups() {
    const s = get()
    const apps = s.externalApps.length > 0 ? new Set(s.externalApps.map((a) => appKeyOf(a.projectId, a.appId))) : null
    const dead = deadFoldKeys(s.prefs.foldedGroups, s.sessions, apps)
    if (dead.length > 0) get().setGroupsFolded(dead, false)
  },

  foldOtherProjects(projectId) {
    set((s) => ({ foldedProjects: blockProjectIds(s.projects).filter((id) => id !== projectId) }))
    get().saveWorkspace()
  },

  arrangeProject(projectId, next) {
    set((s) => ({ projectPanels: { ...s.projectPanels, [projectId]: next } }))
    get().saveWorkspace()
  },

  setAppSpan(projectId, appId, span) {
    const key = appKeyOf(projectId, appId)
    set((s) => {
      const { [key]: _old, ...rest } = s.appSpans
      return { appSpans: span ? { ...rest, [key]: span } : rest }
    })
    get().saveWorkspace()
  },

  async setGridPanelSpan(key, span) {
    await get().setGridPanels(withPanelSpan(get().gridPanels, key, span))
  },

  async setGridPanels(panels) {
    const platform = get().platform
    if (!platform) return
    const before = get().gridPanels
    gridWrites++
    dismissLeft(get, panels)
    set({ gridPanels: panels })
    try {
      set({ gridPanels: sanitizeGridPanels(await platform.grid.set({ panels })) })
    } catch (e) {
      set({ gridPanels: before, toast: `Could not save layout: ${errorMessage(e)}` })
      await get().refreshGrid()
    }
  },

  refreshGrid() {
    let asked = gridWrites
    return coalescedRead(
      'grid',
      get,
      (platform) => {
        asked = gridWrites
        return platform.grid.get()
      },
      (kept) => {
        if (asked !== gridWrites) return true
        const panels = sanitizeGridPanels(kept)
        dismissLeft(get, panels)
        set({ gridPanels: panels })
      },
    )
  },

  setToast(toast, action) {
    set({ toast, toastAction: toast === null ? null : (action ?? null) })
  },
})
