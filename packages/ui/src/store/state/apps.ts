import type { AppArrival } from '@cc/core'
import type {
  ExternalAppInfo,
} from '@cc/protocol/client'

export type AppsSlice = {
  externalAppChanges: Record<string, number>
  externalAppChangedBy: Record<string, string | null>
  externalAppRunChanges: Record<string, number>
  externalApps: ExternalAppInfo[]
  refreshExternalApps(): Promise<void>
  appArrivals: AppArrival[]
  appsSeen: Record<string, string[]>
  dismissAppArrival(key: string): void
  removeUserApp: (appId: string, machine?: string | null) => Promise<boolean>
  setAppOff(projectId: string, appId: string, off: boolean): Promise<void>
  setUsedIn(projectId: string, addonId: string, projects: string[]): Promise<void>
}
