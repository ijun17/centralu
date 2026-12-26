import type { PanelGroup, PanelTab } from '../panelLayout.js'

export type LayoutSlice = {
  expandedDirs: Record<string, string[]>
  showIgnored: boolean
  markdownSource: boolean
  panelOpen: boolean
  panelLayout: PanelGroup[]
  panelSplit: number
  panelWidth: number
  assistantPanelOpen: boolean
  assistantPanelWidth: number
  sidebarWidth: number
  sidebarHidden: boolean
  over: 'sidebar' | 'evidence' | 'assistant-sessions' | null
  foldedProjects: string[]
  toggleProjectFold(projectId: string): void
  setGroupsFolded(keys: string[], folded: boolean): void
  pruneFoldedGroups(): void
  foldOtherProjects(projectId: string): void
  saveWorkspace(): void
  togglePanel(open?: boolean): void
  toggleSidebar(): void
  closeOver: () => void
  setPanelTab(tab: PanelTab): void
  setPanelLayout(groups: PanelGroup[]): void
  setPanelSplit(share: number): void
  setPanelWidth(px: number): void
  setAssistantPanelWidth(px: number): void
  setSidebarWidth(px: number): void
  toggleDir(projectId: string, path: string): void
  setShowIgnored(show: boolean): void
  setMarkdownSource(source: boolean): void
}
