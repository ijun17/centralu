import type {
  UiPreferences,
  UiPreferencesPatch,
  ThemeFileContent,
  ThemeFileEntry,
} from '@cc/protocol/client'

export type WorkspaceSnapshot = {
  focusedSessionId?: string | null
  view?: string
  focusedApp?: { projectId: string | null; appId: string; machine?: string | null } | null
  panelOpen?: boolean
  panelLayout?: { tabs: string[]; active: string }[]
  panelSplit?: number
  panelWidth?: number
  sidebarWidth?: number
  sidebarHidden?: boolean
  markdownSource?: boolean
}

export interface ThemesPort {
  list(): Promise<ThemeFileEntry[]>
  save(id: string | null, content: ThemeFileContent): Promise<ThemeFileEntry>
  importFile(path: string): Promise<ThemeFileEntry>
  remove(id: string): Promise<{ supported: boolean; reason?: string }>
  reveal(id: string): Promise<{ supported: boolean; reason?: string }>
}

export interface PreferencesPort {
  load(): Promise<UiPreferences>
  save(patch: UiPreferencesPatch): Promise<UiPreferences>
}

export interface WorkspacePort {
  save(snapshot: WorkspaceSnapshot): Promise<void>
  load(): Promise<WorkspaceSnapshot | null>
}
