export function sidebarParentOf(
  s: { id: string; parentSessionId?: string | null; askedBy?: string | null },
  inList: (id: string) => boolean,
): string | null {
  const candidates = [s.parentSessionId, s.askedBy]
  return candidates.find((id): id is string => !!id && id !== s.id && inList(id)) ?? null
}

export function sidebarProjectOf<K>(own: K, placeOf: K | undefined, listed: (project: K) => boolean): K {
  return placeOf !== undefined && listed(placeOf) ? placeOf : own
}
