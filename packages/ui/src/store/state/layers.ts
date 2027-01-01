export type Overlay =
  | { kind: 'viewer' }
  | {
      kind: 'git'
      path?: string | null
      staged?: boolean
      sha?: string | null
      sub?: 'changes' | 'history' | 'branches'
      pick: number
    }
  | null

type ToastAction = { label: string; run: () => void }

export type LayersSlice = {
  overlay: Overlay
  inboxOpen: boolean
  schedulesOpen: boolean
  toast: string | null
  toastAction: ToastAction | null
  toastAt: number
  viewerPath: string | null
  viewerProjectId: string | null
  viewerSessionId: string | null
  paletteOpen: boolean
  openLayers: number
  usageOpen: boolean
  settingsOpen: boolean
  settingsRequest: { category: string; at: number } | null
  openSettingsAt(category: string): void
  openFile: (path: string, projectId?: string | null, sessionId?: string | null) => void
  revealFile(path: string, projectId?: string | null, sessionId?: string | null): Promise<void>
  openGit(path?: string, staged?: boolean): void
  openCommit(sha: string): void
  openBranches(): void
  closeOverlay(): void
  toggleInbox(open?: boolean): void
  toggleSchedules: (open?: boolean) => void
  togglePalette(open?: boolean): void
  toggleUsage(open?: boolean): void
  toggleSettings(open?: boolean): void
  setToast: (msg: string | null, action?: ToastAction) => void
}
