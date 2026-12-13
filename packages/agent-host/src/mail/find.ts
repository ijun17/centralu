import { agentLook, atRest, isAssistantKind, type BackgroundTask, type DirectoryEntry, displayName } from '@cc/protocol'

export type FoundEntry = DirectoryEntry & { machineId?: string }

export function roleOf(s: { kind: string; askedBy?: string | null | undefined; startedFromHub?: boolean | undefined }): string {
  if (isAssistantKind(s.kind)) return 'assistant'
  if (s.kind === 'coordinator') return 'coordinator'
  return s.askedBy || s.startedFromHub ? 'child' : 'session'
}

export function entryOf(
  s: {
    id: string
    name: string
    kind: string
    state: string
    askedBy?: string | null | undefined
    startedFromHub?: boolean | undefined
    waitingSince?: number | null | undefined
    createdAt: number
    backgroundTasks?: readonly BackgroundTask[] | undefined
    interruption?: unknown
    pendingApproval?: unknown
    pendingQuestions?: { readonly length: number }
  },
  o: { address: string; project: string | null; machine: string | null; machineId?: string },
): FoundEntry {
  return {
    address: o.address,
    name: displayName(s.name, 120),
    project: o.project === null ? null : displayName(o.project, 80),
    machine: o.machine === null ? null : displayName(o.machine, 80),
    role: roleOf(s),
    state: agentLook(s),
    busy: !atRest(s),
    at: Math.max(s.waitingSince ?? 0, s.createdAt),
    ...(o.machineId ? { machineId: o.machineId } : {}),
  }
}

const wordsOf = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean)

export function scoreOf(e: DirectoryEntry, query: string): number | null {
  const words = wordsOf(query)
  const name = e.name.toLowerCase()
  let score = name === query.trim().toLowerCase() && words.length > 0 ? 100 : 0
  for (const w of words) {
    const s = name.includes(w) ? 8 : (e.project ?? '').toLowerCase().includes(w) ? 4 : (e.machine ?? '').toLowerCase().includes(w) ? 3 : e.role === w || e.state.toLowerCase().includes(w) ? 2 : 0
    if (s === 0) return null
    score += s
  }
  return score
}

export function ranked(entries: readonly FoundEntry[], query: string): FoundEntry[] {
  return entries
    .flatMap((e) => {
      const score = scoreOf(e, query)
      return score === null ? [] : [{ e, score }]
    })
    .sort((a, b) => b.score - a.score || Number(b.e.busy) - Number(a.e.busy) || b.e.at - a.e.at || a.e.address.localeCompare(b.e.address))
    .map((x) => x.e)
}
