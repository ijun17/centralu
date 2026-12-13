import { parseAppKey, type SessionSummary } from '@cc/core'
import { sidebarParentOf } from '@cc/protocol/client'

export const FOLDED_GROUPS_MAX = 500

export const childrenGroupKey = (sessionId: string): string => `session:${sessionId}`
export const appGroupKey = (appKey: string): string => `app:${appKey}`

export function foldGroupsHiding(
  session: SessionSummary,
  all: Readonly<Record<string, SessionSummary>>,
  appKeyOf: (s: SessionSummary) => string | null,
  listedApps: ReadonlySet<string>,
  blockOf: (projectId: string) => string = (id) => id,
): string[] {
  const own = session.appId ? appKeyOf(session) : null
  const appKey = own !== null && listedApps.has(own) ? own : null
  const keys: string[] = appKey !== null ? [appGroupKey(appKey)] : []
  const block = (s: SessionSummary) => (s.projectId ? blockOf(s.projectId) : null)
  const parentId = sidebarParentOf(session, (id) => {
    const parent = all[id]
    if (!parent || block(parent) !== block(session)) return false
    const parentOwn = parent.appId ? appKeyOf(parent) : null
    return (parentOwn !== null && listedApps.has(parentOwn) ? parentOwn : null) === appKey
  })
  if (parentId) keys.push(childrenGroupKey(parentId))
  return keys
}

export function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((k, i) => k === b[i])
}

export function deadFoldKeys(
  keys: readonly string[],
  sessions: Readonly<Record<string, unknown>>,
  apps: ReadonlySet<string> | null,
): string[] {
  return keys.filter((key) => {
    if (key.startsWith('session:')) {
      const id = key.slice('session:'.length)
      return !id.includes('.') && !(id in sessions)
    }
    if (key.startsWith('app:')) {
      const appKey = key.slice('app:'.length)
      const parsed = parseAppKey(appKey)
      if (apps === null || !parsed || parsed.machine || parsed.projectId?.includes('.')) return false
      return !apps.has(appKey)
    }
    return false
  })
}
