import { sameApp, type ExternalAppInfo } from '@cc/protocol/client'
import { appKeyOf } from '@cc/core'

export type ProjectAddon = ExternalAppInfo & { projectId: string }

export function projectAddonsOf(listed: readonly ExternalAppInfo[]): ProjectAddon[] {
  return listed.filter((a): a is ProjectAddon => a.projectId !== null)
}

export function isApp(a: ExternalAppInfo, projectId: string | null | undefined, appId: string, machine?: string | null): boolean {
  return sameApp(a, { projectId, appId, machine })
}

export function gridAppViewKey(projectId: string | null, appId: string): string {
  return `grid:${appKeyOf(projectId, appId)}`
}
