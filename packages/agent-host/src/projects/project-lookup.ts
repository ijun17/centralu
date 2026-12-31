import type { LinkedProject, LinkedSessions } from '../kernel/linked-sessions.js'
import type { AcrossFact } from '../kernel/across-fact.js'
import { find } from '../kernel/find.js'
import { projectShortId, projectsToName } from '../kernel/session-ref.js'
import { awayFor, matchProjects } from './project-match.js'

export type ProjectChoice = { name: string; id: string; machine: string | null; away?: AcrossFact }

export type ProjectLookupTexts = {
  noProjectGiven: string
  noProjectNamed(ref: string, like: readonly string[]): string
  projectsMissing(ref: string, missing: readonly { machine: string; said: AcrossFact }[]): string
  projectMachineDown(ref: string, machine: string, said: AcrossFact): string
  projectAmbiguous(choices: readonly ProjectChoice[]): string
  projectAway(one: ProjectChoice & { machine: string; away: AcrossFact }): string
}

type HereProject = { id: string; name: string; placeOf?: string }

export async function projectNamed<P extends HereProject>(
  wanted: string,
  all: readonly P[],
  reader: LinkedSessions | null,
  texts: ProjectLookupTexts,
): Promise<{ ok: true; here: P } | { ok: true; there: LinkedProject } | { ok: false; error: string; like?: string[] }> {
  const byId = (p: { id: string }) => p.id === wanted || projectShortId(p) === wanted.toLowerCase()
  const here = all.map((p) => ({ ...p, machine: null, machineId: null }))
  const nameable = (lookup: Awaited<ReturnType<LinkedSessions['projects']>> | null) => projectsToName([...here, ...(lookup?.projects ?? [])])
  let there = reader && wanted && !all.some(byId) ? await reader.projects({ ref: wanted }) : null
  let matched = matchProjects(wanted, nameable(there), { everyOne: true })
  const unknownTo = (lookup: { projects: readonly LinkedProject[] }) => !matched.length && !lookup.projects.some(byId)
  if (reader && there && unknownTo(there)) {
    there = await reader.projects({ ref: wanted, anyDown: true, prior: there })
    matched = matchProjects(wanted, nameable(there), { everyOne: true })
  }
  const local = matched.flatMap((m) => all.filter((p) => m.machineId === null && p.id === m.id))
  const remote = matched.flatMap((m) => (there?.projects ?? []).filter((p) => m.machineId !== null && p.id === m.id))
  const missing = there && unknownTo(there) ? awayFor(wanted, there.away, there.machines.map((m) => m.machineId)) : []
  const [down] = missing
  if (down && missing.length === 1 && (wanted.includes('/') || wanted.startsWith(`${down.machineId}.`))) return { ok: false, error: texts.projectMachineDown(wanted, down.machine, down.said) }
  if (missing.length) return { ok: false, error: texts.projectsMissing(wanted, missing) }
  if (local.length + remote.length > 1) {
    const choices = [...local.map((p) => ({ name: p.name, id: p.id, machine: null })), ...remote.map((p) => ({ name: p.name, id: p.id, machine: p.machine, ...(p.away ? { away: p.away } : {}) }))]
    return { ok: false, error: texts.projectAmbiguous(choices) }
  }
  const [one] = remote
  if (one?.away) return { ok: false, error: texts.projectAway({ name: one.name, id: one.id, machine: one.machine, away: one.away }) }
  if (one) return { ok: true, there: one }
  const [mine] = local
  if (mine) return { ok: true, here: mine }
  if (!wanted) return { ok: false, error: texts.noProjectGiven }
  const names = nameable(there).map((p) => (p.machine ? `${p.machine}/${p.name}` : p.name))
  const like = find(wanted, names, (n) => [n])
  return { ok: false, error: texts.noProjectNamed(wanted, like), like }
}
