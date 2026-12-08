import { projectShortId } from '../kernel/session-ref.js'

/** A project a name may point at: this computer's (`machine` null) or a linked machine's (#700), its `id` then `<machine id>.<project id>` */
export type ProjectCandidate = { id: string; name: string; machine: string | null; machineId: string | null; label?: string }

/**
 * The projects a name, an id or a machine-qualified name points at (#700). The first of these that finds anything wins:
 *
 *   1. the id (a qualified id for a linked machine's project, which is always unambiguous)
 *   2. the name as written
 *   3. `<machine>/<name>`, the machine by its id or the name the person gave it, case aside
 *   4. the name, case aside
 *
 * One project per machine counts (the first; `everyOne` keeps all, for a caller that refuses two of one name). More than one
 * is left only for one name on two machines: the caller refuses and lists them, as a guess would pick the wrong disk.
 */
export function matchProjects(asked: string, projects: readonly ProjectCandidate[], o: { everyOne?: boolean } = {}): ProjectCandidate[] {
  const wanted = asked.trim()
  const firstPerMachine = (found: ProjectCandidate[]): ProjectCandidate[] => {
    if (o.everyOne) return found
    const seen = new Set<string | null>()
    return found.filter((p) => !seen.has(p.machineId) && !!seen.add(p.machineId))
  }
  const tiers: (() => ProjectCandidate[])[] = [
    () => projects.filter((p) => p.id === wanted),
    // The short id every answer shows (`projectShortId`)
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
