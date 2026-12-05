import { oneLineText } from '@cc/protocol'
import { projectShortId } from '../session-ref.js'

/** The task as one line on a card; past `max` characters it says how much there is in all (#838) */
export function taskLine(task: string, max = 160): string {
  const flat = oneLineText(task)
  return flat.length > max ? `${flat.slice(0, max)}… (cut here; ${flat.length} characters in all)` : flat
}

/**
 * A project a start may name: one of this computer's (`machine` null) or one on a linked machine (#700), whose `id` is
 * machine-qualified (`<machine id>.<project id>`). A hub's goes by its label (`label`); `machineId` tells two hubs apart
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
