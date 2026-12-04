import { oneLineText } from '@cc/protocol'
import { projectShortId } from '../session-ref.js'

/** The task line a card shows, the cut of a long answer, and project names matched */

export type AskedHere = { project: string; here: string }

export type AskNoSession = (to: AskedHere, wanted: string | undefined, sessions: readonly { id: string; name: string; state: string; lastActive: string | null }[]) => string

/** How long a machine's ask waits for its turn before it answers "still working": under Codex's 300 s ceiling for an MCP call */
export const ASK_WAIT_MS = 240_000

/** How much of a linked machine's last message is read for an answer (#700, #1038); `clipAnswer` then cuts it to the usual size */
export const ANSWER_READ_MAX_CHARS = 100_000

/** The longest answer handed back whole. Past it, the head and the tail are kept: a report puts its findings first and the paths last */
const ANSWER_MAX_CHARS = 6000
const ANSWER_HEAD_CHARS = 4500
const ANSWER_TAIL_CHARS = 1200

/** The task as one line on the consent card; past `max` characters it says how much there is in all (#838) */
export function taskLine(task: string, max = 160): string {
  const flat = oneLineText(task)
  return flat.length > max ? `${flat.slice(0, max)}… (cut here; ${flat.length} characters in all)` : flat
}

/**
 * A project ask_project may name: one of this computer's (`machine` null) or one on a linked machine (#700), whose `id`
 * is machine-qualified (`<machine id>.<project id>`) as everywhere the hub names a remote id. A hub's goes by its label
 * (`label`), which two hubs may share: `machineId` is the hub's id, which tells them apart
 */
export type AskableProject = { id: string; name: string; machine: string | null; machineId: string | null; label?: string }

/**
 * The projects a name, an id or a machine-qualified name points at (#700). The first of these that finds anything wins:
 *
 *   1. the id (a qualified id for a linked machine's project, which is always unambiguous)
 *   2. the name as written
 *   3. `<machine>/<name>`, the machine by its id or the name the person gave it, case aside
 *   4. the name, case aside
 *
 * One project per machine counts (unless `everyOne`, for the caller that refuses two of one name on this computer): two projects of one name on this computer were never refused (the first is taken), and
 * a machine's two are no different. What is left is more than one only when the same name is on two machines, and the
 * caller then refuses and lists them, because guessing would send the work to the wrong disk.
 */
export function matchProjects(asked: string, projects: readonly AskableProject[], o: { everyOne?: boolean } = {}): AskableProject[] {
  const wanted = asked.trim()
  const firstPerMachine = (found: AskableProject[]): AskableProject[] => {
    if (o.everyOne) return found
    const seen = new Set<string | null>()
    return found.filter((p) => !seen.has(p.machineId) && !!seen.add(p.machineId))
  }
  const tiers: (() => AskableProject[])[] = [
    () => projects.filter((p) => p.id === wanted),
    // As every answer shows it (`projectShortId`): one id on two machines is asked about, as one name is
    () => projects.filter((p) => projectShortId(p) === wanted.toLowerCase()),
    () => projects.filter((p) => p.name === wanted),
    () => {
      const slash = wanted.indexOf('/')
      if (slash <= 0) return []
      const machine = wanted.slice(0, slash).trim().toLowerCase()
      const name = wanted.slice(slash + 1).trim()
      const there = projects.filter((p) => p.machineId !== null && (p.machineId === machine || p.label === machine || p.machine?.toLowerCase() === machine))
      return there.some((p) => p.name === name) ? there.filter((p) => p.name === name) : there.filter((p) => p.name.toLowerCase() === name.toLowerCase())
    },
    () => projects.filter((p) => p.name.toLowerCase() === wanted.toLowerCase()),
  ]
  for (const tier of tiers) {
    const found = firstPerMachine(tier())
    if (found.length) return found
  }
  return []
}

/** What a caller reads of a child's turn that ended with nothing to say (#1604): not an empty answer, which reads as one that was not read */
export const NO_WORDS = '(its turn ended without saying anything: reading the session shows what it did)'

/**
 * A long answer cut in the middle, with where the whole of it is: `readAt` (#1186), the read that shows what the cut left out, as
 * the caller words it (a plain read would cut the middle again); without it (a hub's session), the session is named alone.
 */
export function clipAnswer(answer: string, sessionName: string, readAt?: string): string {
  if (answer.length <= ANSWER_MAX_CHARS) return answer
  const cut = answer.length - ANSWER_HEAD_CHARS - ANSWER_TAIL_CHARS
  const where = readAt ?? `the whole answer is in the session "${sessionName}"`
  return answer.slice(0, ANSWER_HEAD_CHARS) + `
…[${cut} characters cut here; ${where}]…
` + answer.slice(-ANSWER_TAIL_CHARS)
}

/**
 * Of the machines a lookup could not ask, those a missing `wanted` may be on: all for a bare name, else only the one it is
 * qualified with (`<machine>/<name>`, or an id that starts with a machine's). `known`: every machine the lookup saw
 */
export function awayFor<A extends { machine: string; machineId: string }>(wanted: string, away: readonly A[], known: readonly string[]): A[] {
  const slash = wanted.indexOf('/')
  const prefix = slash > 0 ? wanted.slice(0, slash).trim().toLowerCase() : null
  const byId = [...known, ...away.map((a) => a.machineId)].some((id) => wanted.startsWith(`${id}.`))
  if (prefix === null && !byId) return [...away]
  return away.filter((a) => a.machineId === prefix || a.machine.toLowerCase() === prefix || wanted.startsWith(`${a.machineId}.`))
}

/**
 * The ordinary session an ask names: by id, or by name (any case) when exactly one has it, and when none is named the only one there
 * is. Otherwise the refusal that lists them with when each last moved (`MachineAskTexts.askNoSession`). `lastActive` reads a session's time
 * lazily (only a refusal lists it); absent, the session's own `lastActive`
 */
export function pickAskedSession<S extends { id: string; name: string; state: string; lastActive?: string }>(
  sessions: readonly S[],
  wanted: string | undefined,
  to: AskedHere,
  texts: { askNoSession: AskNoSession },
  lastActive: (s: S) => string | undefined = (s) => s.lastActive,
): { chosen: S } | { error: string } {
  const named = wanted ? sessions.filter((s) => s.name.toLowerCase() === wanted.toLowerCase()) : sessions
  const chosen = sessions.find((s) => s.id === wanted) ?? (named.length === 1 ? named[0] : undefined)
  if (chosen) return { chosen }
  return { error: texts.askNoSession(to, wanted, sessions.map((s) => ({ id: s.id, name: s.name, state: s.state, lastActive: lastActive(s) ?? null }))) }
}
