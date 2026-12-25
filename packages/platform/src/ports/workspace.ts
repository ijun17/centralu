export type WorkspaceSnapshot = {
  focusedSessionId?: string | null
  view?: string
  focusedApp?: { projectId: string | null; appId: string; machine?: string | null } | null
  panelOpen?: boolean
  panelLayout?: { tabs: string[]; active: string }[]
  panelSplit?: number
  panelWidth?: number
  assistantPanelOpen?: boolean
  assistantPanelWidth?: number
  sidebarWidth?: number
  sidebarHidden?: boolean
  markdownSource?: boolean
}
