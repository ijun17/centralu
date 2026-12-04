import { agentDepthOf, sidebarParentOf, type SessionInfo, type UiPreferences } from '@cc/protocol'
import type { LevelHeld } from './start-facts.js'

/*
 * How deep sessions may start others (#867, docs/agent-host/tool-profiles.md "Levels"): by a session's level, its height in
 * its project's sidebar, fixed when it is made. A session directly under its project is level 1 (the person's sessions, and
 * one another project's session started there), a child of a session of the same project one deeper, and an app's session
 * that hangs under no session 2, under its app. Mail, links and machines change no level. A session at the deepest level the
 * person allows starts no session anywhere: not in its own project, where the new one would be deeper, nor in another
 * project or on a linked machine, where it would be level 1 and could start more again (#2633, a default the owner may
 * loosen). A level that cannot be read is held at the limit.
 */

type Placed = Pick<SessionInfo, 'id' | 'projectId' | 'appId' | 'forkedFrom' | 'parentSessionId' | 'askedBy'>

/** The level a session being made gets: one under its sidebar parent's, else 1, or 2 for an app's. null when its parent's is unknown */
export function levelAtStart(s: Placed, meta: ReadonlyMap<string, Pick<SessionInfo, 'projectId' | 'level'>>): number | null {
  const parent = sidebarParentOf(s, (id) => meta.has(id) && meta.get(id)?.projectId === s.projectId)
  if (!parent) return s.appId ? 2 : 1
  const above = meta.get(parent)?.level
  return typeof above === 'number' ? above + 1 : null
}

/** How many levels the person lets a project have: the stored setting counts the levels below the first, so its default 1 is 2 */
export const levelsAllowed = (prefs: Pick<UiPreferences, 'agentDepth'>): number => agentDepthOf(prefs) + 1

/** Where `caller` stands when the levels let it start no session, or null when they do */
export function levelRefusal(caller: Pick<SessionInfo, 'level'> | undefined, prefs: Pick<UiPreferences, 'agentDepth'>): LevelHeld | null {
  const allowed = levelsAllowed(prefs)
  const level = caller?.level
  if (typeof level === 'number' && level + 1 <= allowed) return null
  return { level: typeof level === 'number' ? level : null, allowed }
}
