import { projectShortId } from '../kernel/session-ref.js'

export type ProjectCandidate = { id: string; name: string; machine: string | null; machineId: string | null; label?: string }

export function matchProjects(asked: string, projects: readonly ProjectCandidate[], o: { everyOne?: boolean } = {}): ProjectCandidate[] {
  const wanted = asked.trim()
  const firstPerMachine = (found: ProjectCandidate[]): ProjectCandidate[] => {
    if (o.everyOne) return found
    const seen = new Set<string | null>()
    return found.filter((p) => !seen.has(p.machineId) && !!seen.add(p.machineId))
  }
  const tiers: (() => ProjectCandidate[])[] = [
    () => projects.filter((p) => p.id === wanted),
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

export function awayFor<A extends { machine: string; machineId: string }>(wanted: string, away: readonly A[], known: readonly string[]): A[] {
  const slash = wanted.indexOf('/')
  const prefix = slash > 0 ? wanted.slice(0, slash).trim().toLowerCase() : null
  const byId = [...known, ...away.map((a) => a.machineId)].some((id) => wanted.startsWith(`${id}.`))
  if (prefix === null && !byId) return [...away]
  return away.filter((a) => a.machineId === prefix || a.machine.toLowerCase() === prefix || wanted.startsWith(`${a.machineId}.`))
}
