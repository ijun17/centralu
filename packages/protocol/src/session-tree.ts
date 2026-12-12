/**
 * The one parent rule of the sidebar's session tree, for the window's tree and fold reveal and for the agents' `sessions
 * find`, so both draw the same tree: a worktree session under the one that held it (#69), else under the session that
 * started it. A parent that is not in the list (archived, or in another project) is none, so the session stands at the top
 * of its project.
 */
export function sidebarParentOf(
  s: { id: string; parentSessionId?: string | null; askedBy?: string | null },
  inList: (id: string) => boolean,
): string | null {
  const candidates = [s.parentSessionId, s.askedBy]
  return candidates.find((id): id is string => !!id && id !== s.id && inList(id)) ?? null
}

/**
 * The project whose list a project's sessions join, in the window and in `sessions find` alike (#2677): a place
 * (`ProjectInfo.placeOf`) joins the project it was made of while that project is listed, so its sessions hang under the
 * session that started them. Any other project, or a place whose project is gone, is its own.
 */
export function sidebarProjectOf<K>(own: K, placeOf: K | undefined, listed: (project: K) => boolean): K {
  return placeOf !== undefined && listed(placeOf) ? placeOf : own
}
