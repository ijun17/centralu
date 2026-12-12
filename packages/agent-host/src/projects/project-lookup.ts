import type { LinkedProject, LinkedSessions } from '../kernel/linked-sessions.js'
import type { AcrossFact } from '../kernel/across-fact.js'
import { find } from '../kernel/find.js'
import { sidebarProjectOf } from '@cc/protocol'
import { awayFor, matchProjects } from './project-match.js'

/** A project of a lookup's answer, with the machine it is on (null: this computer) and why that machine cannot be asked */
export type ProjectChoice = { name: string; id: string; machine: string | null; away?: AcrossFact }

/** A project lookup's refusals, which the MCP module words (`PROJECT_LOOKUP_TEXTS`, tools/project-texts.ts) */
export type ProjectLookupTexts = {
  noProjectGiven: string
  noProjectNamed(ref: string, like: readonly string[]): string
  projectsMissing(ref: string, missing: readonly { machine: string; said: AcrossFact }[]): string
  projectMachineDown(ref: string, machine: string, said: AcrossFact): string
  projectAmbiguous(choices: readonly ProjectChoice[]): string
  projectAway(one: ProjectChoice & { machine: string; away: AcrossFact }): string
}

/** A project of this computer as the lookup reads it */
type HereProject = { id: string; name: string }

/**
 * The one project a name or id names, on this computer or a linked machine (#82 phase 4): every start into another project
 * reads it so. This computer's own id is exact and asks no machine; any other name is looked for on the linked machines
 * too, so one name on two computers is asked about rather than guessed, and a machine that is down is tried once (#1547)
 */
export async function projectNamed<P extends HereProject>(
  wanted: string,
  all: readonly P[],
  reader: LinkedSessions | null,
  texts: ProjectLookupTexts,
): Promise<{ ok: true; here: P } | { ok: true; there: LinkedProject } | { ok: false; error: string; like?: string[] }> {
  const exactHere = all.some((p) => p.id === wanted)
  // One match for every name of a project (`matchProjects`): the id, the exact name, `<machine>/<name>`, then the name in any case
  const found = (machineProjects: readonly LinkedProject[]) =>
    matchProjects(
      wanted,
      [...all.map((p) => ({ id: p.id, name: p.name, machine: null, machineId: null })), ...machineProjects.map((p) => ({ id: p.id, name: p.name, machine: p.machine, machineId: p.machineId }))],
      { everyOne: true },
    )
  // A place of a project here is that project's, as the window and `find` draw it (`sidebarProjectOf`, #2677): not one to name
  const own = (lookup: Awaited<ReturnType<LinkedSessions['projects']>>) => ({
    ...lookup,
    projects: lookup.projects.filter((p) => sidebarProjectOf(p.id, p.placeOf, (id) => all.some((x) => x.id === id)) === p.id),
  })
  let there = reader && wanted && !exactHere ? own(await reader.projects({ ref: wanted })) : null
  let matched = found(there?.projects ?? [])
  if (reader && there && !matched.length) {
    there = own(await reader.projects({ ref: wanted, anyDown: true, prior: there }))
    matched = found(there.projects)
  }
  const local = matched.flatMap((m) => all.filter((p) => m.machineId === null && p.id === m.id))
  const remote = matched.flatMap((m) => (there?.projects ?? []).filter((p) => m.machineId !== null && p.id === m.id))
  const missing = there && !matched.length ? awayFor(wanted, there.away, there.machines.map((m) => m.machineId)) : []
  // Named with its machine, which is down: refused, never read as missing
  const [down] = missing
  if (down && missing.length === 1 && (wanted.includes('/') || wanted.startsWith(`${down.machineId}.`))) return { ok: false, error: texts.projectMachineDown(wanted, down.machine, down.said) }
  if (missing.length) return { ok: false, error: texts.projectsMissing(wanted, missing) }
  if (local.length + remote.length > 1) {
    // One name on two machines: guessing would start the work on the wrong disk. A machine that cannot be asked just
    // now counts too (`away`): its project may be the one meant
    const choices = [...local.map((p) => ({ name: p.name, id: p.id, machine: null })), ...remote.map((p) => ({ name: p.name, id: p.id, machine: p.machine, ...(p.away ? { away: p.away } : {}) }))]
    return { ok: false, error: texts.projectAmbiguous(choices) }
  }
  const [one] = remote
  // Found only from the mirror: refused now, rather than a create sent over a link that did not answer a list
  if (one?.away) return { ok: false, error: texts.projectAway({ name: one.name, id: one.id, machine: one.machine, away: one.away }) }
  if (one) return { ok: true, there: one }
  const [mine] = local
  if (mine) return { ok: true, here: mine }
  if (!wanted) return { ok: false, error: texts.noProjectGiven }
  // Each as it is given back: a linked machine's by `<machine>/<name>`
  const names = [...all.map((p) => p.name), ...(there?.projects ?? []).map((p) => `${p.machine}/${p.name}`)]
  const like = find(wanted, names, (n) => [n])
  return { ok: false, error: texts.noProjectNamed(wanted, like), like }
}
