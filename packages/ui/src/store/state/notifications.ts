import type {
  NotifyPolicy,
} from '@cc/core'

export type RaisedRow = { id: string; line: string }

export type NotificationsSlice = {
  appFocused: boolean
  completion: { sessionId: string; at: number } | null
  raised: RaisedRow[]
  setAppFocused(focused: boolean): void
  takeRaised(): RaisedRow[]
  setNotifyPolicy: (p: NotifyPolicy) => void
}
