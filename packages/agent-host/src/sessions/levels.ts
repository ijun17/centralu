import { agentDepthOf, sidebarParentOf, type SessionInfo, type UiPreferences } from '@cc/protocol'
import type { LevelHeld } from './start-facts.js'

type Placed = Pick<SessionInfo, 'id' | 'projectId' | 'appId' | 'parentSessionId' | 'askedBy'>

export function levelAtStart(s: Placed, meta: ReadonlyMap<string, Pick<SessionInfo, 'projectId' | 'level'>>): number | null {
  const parent = sidebarParentOf(s, (id) => meta.has(id) && meta.get(id)?.projectId === s.projectId)
  if (!parent) return s.appId ? 2 : 1
  const above = meta.get(parent)?.level
  return typeof above === 'number' ? above + 1 : null
}

export const levelsAllowed = (prefs: Pick<UiPreferences, 'agentDepth'>): number => agentDepthOf(prefs) + 1
export type LevelsAllowed = typeof levelsAllowed

export function levelRefusal(caller: Pick<SessionInfo, 'level'> | undefined, prefs: Pick<UiPreferences, 'agentDepth'>): LevelHeld | null {
  const allowed = levelsAllowed(prefs)
  const level = caller?.level
  if (typeof level === 'number' && level + 1 <= allowed) return null
  return { level: typeof level === 'number' ? level : null, allowed }
}
