/**
 * The one parent rule of the sidebar's session tree, for the window's tree and fold reveal and for the agents' `sessions
 * find`, so both draw the same tree: a fork under its source (#677), a worktree session under the one that held it (#69),
 * else under the session that started it. A parent that is not in the list (archived, or in another project) is none, so
 * the session stands at the top of its project.
 */
export function sidebarParentOf(
  s: { id: string; forkedFrom?: string | null; parentSessionId?: string | null; askedBy?: string | null },
  inList: (id: string) => boolean,
): string | null {
  const candidates = [s.forkedFrom, s.parentSessionId, s.askedBy]
  return candidates.find((id): id is string => !!id && id !== s.id && inList(id)) ?? null
}
