import type {
  AppToolResult,
} from '@cc/platform/ports'

export type PinnedView = {
  key: string
  projectId: string
  appId: string
  phase: 'idle' | 'opening' | 'open' | 'failed' | 'restarting'
  instanceId: string | null
  toolInput: Record<string, unknown> | undefined
  toolResult: AppToolResult | undefined
  error: string | null
  codeStamp?: string | null
  updatedAt?: number | null
  stale?: boolean
}

export type InlineView = {
  reopening?: boolean
  callId: string
  appId: string
  projectId: string | null
  tool: string
  state: 'live' | 'closing' | 'parked'
  instanceId: string | null
  toolInput?: Record<string, unknown>
  toolResult?: AppToolResult
  cancelled?: string
  rejected?: string
  reason?: string
  kept: boolean
  liveAt: number
  codeStamp?: string | null
  updatedAt?: number
  stale?: boolean
}

export type AppViewsSlice = {
  focusedApp: { projectId: string; appId: string } | null
  pinnedViews: PinnedView[]
  inlineViews: Record<string, Record<string, InlineView>>
  inlineFramesVersion: number
  closeInlineView(sessionId: string, callId: string, reason: string): Promise<void>
  reopenInlineView(sessionId: string, callId: string): Promise<void>
  sendViewMessage(sessionId: string, instanceId: string, text: string): Promise<boolean>
  openApp(projectId: string, appId: string): void
  ensurePinnedView(projectId: string, appId: string): void
  ensureGridAppView(projectId: string, appId: string): void
  dismissPinnedView(key: string): Promise<void>
  leavePinnedView(key: string): boolean
  startPinnedView(key: string): Promise<void>
  releasePinnedView(key: string): void
  closeApp(key: string): void
  restartApp(key: string): Promise<void>
  stopApp: (app: { key: string; appId: string; projectId: string }) => Promise<void>
  reloadPinnedView(key: string): Promise<void>
  reloadInlineView(sessionId: string, callId: string): Promise<void>
}
