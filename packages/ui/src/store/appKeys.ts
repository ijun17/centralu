import { sameApp, type ExternalAppInfo } from '@cc/protocol/client'
import { appKeyOf } from '@cc/core'

export type ProjectMiniapp = ExternalAppInfo & { projectId: string }

export function projectMiniappsOf(listed: readonly ExternalAppInfo[]): ProjectMiniapp[] {
  return listed.filter((a): a is ProjectMiniapp => a.projectId !== null)
}

export function isApp(a: ExternalAppInfo, projectId: string | null | undefined, appId: string): boolean {
  return sameApp(a, { projectId, appId })
}

export function gridAppViewKey(projectId: string | null, appId: string): string {
  return `grid:${appKeyOf(projectId, appId)}`
}
