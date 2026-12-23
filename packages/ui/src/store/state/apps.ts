import type { AppArrival } from '@cc/core'
import type { MiniappInfo } from '@cc/protocol/client'
import type { ProjectMiniapp } from '../appKeys.js'

export type AppsSlice = {
  externalAppChanges: Record<string, number>
  externalAppChangedBy: Record<string, string | null>
  externalAppRunChanges: Record<string, number>
  externalApps: ProjectMiniapp[]
  unplacedMiniapps: MiniappInfo[]
  refreshExternalApps(): Promise<void>
  appArrivals: AppArrival[]
  appsSeen: Record<string, string[]>
  dismissAppArrival(key: string): void
  setAppOff(projectId: string, appId: string, off: boolean): Promise<void>
  setUsedIn(projectId: string, miniappId: string, projects: string[]): Promise<void>
}
