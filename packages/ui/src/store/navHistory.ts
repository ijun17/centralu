export type Screen =
  | { kind: 'session'; id: string }
  | { kind: 'project'; id: string }
  | { kind: 'app'; projectId: string | null; appId: string; machine?: string | null }
  | { kind: 'grid' }
  | { kind: 'report'; id: string | null }
  | { kind: 'assistant' }
  | { kind: 'settings' }
  | { kind: 'file'; path: string; projectId: string | null; sessionId?: string | null; under: Screen | null }
  | {
      kind: 'git'
      sub: 'changes' | 'history' | 'branches'
      path: string | null
      sha: string | null
      staged: boolean | null
      under: Screen | null
    }

export type NavHistory = { entries: Screen[]; index: number }

export const EMPTY_NAV: NavHistory = { entries: [], index: -1 }

export const NAV_LIMIT = 50

export function sameScreen(a: Screen | undefined, b: Screen | undefined): boolean {
  if (!a || !b || a.kind !== b.kind) return false
  switch (a.kind) {
    case 'session':
    case 'project':
      return a.id === (b as typeof a).id
    case 'app':
      return (
        a.projectId === (b as typeof a).projectId &&
        a.appId === (b as typeof a).appId &&
        (a.machine ?? null) === ((b as typeof a).machine ?? null)
      )
    case 'report':
      return b.kind === 'report' && a.id === b.id
    case 'file':
      return a.path === (b as typeof a).path && a.projectId === (b as typeof a).projectId && (a.sessionId ?? null) === ((b as typeof a).sessionId ?? null)
    case 'git': {
      const c = b as typeof a
      return a.sub === c.sub && a.path === c.path && a.sha === c.sha && a.staged === c.staged
    }
    default:
      return true
  }
}

export function visit(h: NavHistory, screen: Screen): NavHistory {
  if (sameScreen(h.entries[h.index], screen)) return h
  const entries = [...h.entries.slice(0, h.index + 1), screen].slice(-NAV_LIMIT)
  return { entries, index: entries.length - 1 }
}

export function closeLayer(h: NavHistory, under: Screen): NavHistory {
  const kind = h.entries[h.index]?.kind
  if (
    (kind === 'settings' || kind === 'file' || kind === 'git') &&
    sameScreen(h.entries[h.index - 1], under)
  ) {
    return { entries: h.entries, index: h.index - 1 }
  }
  return visit(h, under)
}

export function step(
  h: NavHistory,
  dir: -1 | 1,
  exists: (s: Screen) => boolean,
): { history: NavHistory; screen: Screen | null } {
  const entries = [...h.entries]
  let index = h.index
  let i = index + dir
  while (i >= 0 && i < entries.length) {
    const candidate = entries[i]!
    if (exists(candidate) && !sameScreen(candidate, entries[index])) {
      return { history: { entries, index: i }, screen: candidate }
    }
    entries.splice(i, 1)
    if (dir < 0) {
      index--
      i--
    }
  }
  return { history: entries.length === h.entries.length ? h : { entries, index }, screen: null }
}

export function canStep(h: NavHistory, dir: -1 | 1, exists: (s: Screen) => boolean): boolean {
  return step(h, dir, exists).screen !== null
}
