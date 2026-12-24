import { sameApp, type MiniappInfo } from '@cc/protocol/client'
import { appKeyOf } from '@cc/core'

export type ProjectMiniapp = MiniappInfo & { projectId: string }

export function splitListedMiniapps(listed: readonly MiniappInfo[]): { externalApps: ProjectMiniapp[]; unplacedMiniapps: MiniappInfo[] } {
  return {
    externalApps: listed.filter((a): a is ProjectMiniapp => a.projectId !== null),
    unplacedMiniapps: listed.filter((a) => a.projectId === null && a.status === 'invalid'),
  }
}

export function isApp(a: MiniappInfo, projectId: string | null | undefined, appId: string): boolean {
  return sameApp(a, { projectId, appId })
}

export function gridAppViewKey(projectId: string | null, appId: string): string {
  return `grid:${appKeyOf(projectId, appId)}`
}
