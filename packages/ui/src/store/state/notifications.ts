import type {
  NotifyPolicy,
} from '@cc/core'

export type Notice = {
  sessionId: string
  kind: 'done' | 'approval' | 'error' | 'agent_start' | 'question'
  name: string
  at: number
}

export type NotificationsSlice = {
  appFocused: boolean
  completion: { sessionId: string; at: number } | null
  notices: Notice[]
  setAppFocused(focused: boolean): void
  dismissNotices(sessionIds: string[]): void
  setNotifyPolicy(p: NotifyPolicy): void
}
