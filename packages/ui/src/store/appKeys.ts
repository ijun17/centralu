import { sameApp, type ExternalAppInfo } from '@cc/protocol/client'
import { appKeyOf } from '@cc/core'

export function isApp(a: ExternalAppInfo, projectId: string | null | undefined, appId: string, machine?: string | null): boolean {
  return sameApp(a, { projectId, appId, machine })
}

export function gridAppViewKey(projectId: string | null, appId: string, machine?: string | null): string {
  return `grid:${appKeyOf(projectId, appId, machine)}`
}
