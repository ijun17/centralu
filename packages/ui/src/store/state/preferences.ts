import type {
  UiPreferences,
  UiPreferencesPatch,
  PageFile,
  UpdateStatus,
  AgentVersions,
  ToolSetup,
  SleepPolicy,
  HostRequest,
} from '@cc/protocol/client'

export type PreferencesSlice = {
  pages: PageFile[]
  refreshPages(): Promise<void>
  answerPageQuestion(requestId: string, name: string): Promise<void>
  update: UpdateStatus | null
  agentVersions: AgentVersions | null
  toolSetups: Partial<Record<string, ToolSetup>>
  sleepPolicy: SleepPolicy | null
  prefs: UiPreferences
  hostRequests: HostRequest[]
  hostRequestsHeard: number
  refreshHostRequests(): Promise<void>
  answerHostRequest(requestId: string, decision: 'allow' | 'deny'): Promise<void>
  checkUpdate(force?: boolean): Promise<void>
  setUpdateAuto(enabled: boolean): Promise<void>
  setUpdateAutoApply(enabled: boolean): Promise<void>
  checkAgentVersions(force?: boolean): Promise<void>
  setAgentAutoApply(enabled: boolean): Promise<void>
  loadSleepPolicy(): Promise<void>
  setSleepAfter(afterMinutes: number | null): Promise<void>
  applyAgentVersions(machine?: string | null): Promise<void>
  setPrefs: (patch: UiPreferencesPatch) => Promise<void>
  refreshPrefs(): Promise<void>
  applyUpdate(): Promise<void>
  applyUpdateNow(): Promise<string | null>
  answerApplyRequest(requestId: string): Promise<void>
  runApplyRequest(requestId: string, ticket: string, unasked?: boolean): Promise<void>
}
