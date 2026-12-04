import { agentDepthOf, sidebarParentOf, type SessionInfo, type UiPreferences } from '@cc/protocol'

/*
 * How deep sessions may start others (#867, docs/agent-host/tool-profiles.md "Levels"): by a session's level, its height in
 * its project's sidebar, fixed when it is made. A session directly under its project is level 1 (the person's sessions, and
 * one another project's session started there), a child of a session of the same project one deeper, and an app's session
 * that hangs under no session 2, under its app. Mail, links and machines change no level. A start whose new session would
 * be deeper than the person allows is refused; a level that cannot be read is held at the limit.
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

/** Why a start by `caller` into `projectId` is refused by the levels, or null when the new session's level is allowed */
export function levelRefusal(caller: Pick<SessionInfo, 'projectId' | 'level'> | undefined, projectId: string | null, prefs: Pick<UiPreferences, 'agentDepth'>): string | null {
  const allowed = levelsAllowed(prefs)
  // Another project's session is level 1 there, whatever the caller's level here
  if (caller && caller.projectId !== projectId) return null
  const level = caller?.level
  if (typeof level === 'number' && level + 1 <= allowed) return null
  const where = typeof level === 'number' ? `you are at level ${level} of your project, the deepest the person allows` : 'your level could not be read, so you are held at the deepest the person allows'
  return `${where}. Do the work yourself, or say in your reply what is needed; the person can raise the limit.`
}
