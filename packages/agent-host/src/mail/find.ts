import { agentLook, atRest, isAssistantKind, oneLineText, type BackgroundTask, type DirectoryEntry } from '@cc/protocol'

/**
 * Finding the recipient across machines (#2067 item 3, docs/plans/linked-mail.md §8): one directory of sessions, this
 * host's and those it reaches over its links, searched by words and answered in few lines a model reads cheaply.
 *
 * The directory is what the host already lists, never a second record: its own sessions (`listSessions`), on a hub each
 * linked machine's from the mirror it keeps (`LinkedMachine.lastKnown`), and on a machine each hub's answer to
 * `hub.find`. The ranking is one function, so every side ranks alike and a machine merges a hub's answer with its own.
 */

/** The most sessions one answer lists: the answer's size stays the same however many sessions there are */
export const FIND_LIMIT = 8

/** A directory entry with the machine it came from on a hub (its link's id), which a hub leaves out of that machine's own search */
export type FoundEntry = DirectoryEntry & { machineId?: string }

/** What a session of a host is to a sender, in one word a search can name */
export function roleOf(s: { kind: string; askedBy?: string | null | undefined; startedFromHub?: boolean | undefined }): string {
  if (isAssistantKind(s.kind)) return 'assistant'
  if (s.kind === 'coordinator') return 'coordinator'
  return s.askedBy || s.startedFromHub ? 'child' : 'session'
}

/**
 * A session as the directory lists it: where it stands as agent_session says it (`agentLook`), and busy unless at rest
 * (`atRest`, #2158). One paused on its own background work (#2146) is busy, and says `paused`
 */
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
    name: oneLineText(s.name, 120),
    project: o.project === null ? null : oneLineText(o.project, 80),
    machine: o.machine === null ? null : oneLineText(o.machine, 80),
    role: roleOf(s),
    state: agentLook(s),
    busy: !atRest(s),
    at: Math.max(s.waitingSince ?? 0, s.createdAt),
    ...(o.machineId ? { machineId: o.machineId } : {}),
  }
}

const wordsOf = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean)

/**
 * How well an entry matches the words, or null when one word matches nothing: a word in the name counts most, then in the
 * project, the machine, and the role or state. The whole query as the exact name counts above all
 */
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

/** The entries that match, best first: by score, then at work now, then the most recently waiting or started */
export function ranked(entries: readonly FoundEntry[], query: string): FoundEntry[] {
  return entries
    .flatMap((e) => {
      const score = scoreOf(e, query)
      return score === null ? [] : [{ e, score }]
    })
    .sort((a, b) => b.score - a.score || Number(b.e.busy) - Number(a.e.busy) || b.e.at - a.e.at || a.e.address.localeCompare(b.e.address))
    .map((x) => x.e)
}

/** The entries whose name is `name` exactly, in any case: what `mail send` with a name resolves across machines */
export function named(entries: readonly FoundEntry[], name: string): FoundEntry[] {
  const n = name.trim().toLowerCase()
  return entries.filter((e) => e.name.trim().toLowerCase() === n)
}
