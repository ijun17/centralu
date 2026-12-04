import { awayPhrase, type LinkedProject, type LinkedSessions } from '../adapters/contract.js'
import { awayRefusal, tryAgainAfter } from '../links/machine-reach.js'
import { find } from '../find.js'
import { trustedJsonText } from '../json-value.js'
import { awayFor, matchProjects } from './ask-project.js'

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
): Promise<{ ok: true; here: P } | { ok: true; there: LinkedProject } | { ok: false; error: string; like?: string[] }> {
  const exactHere = all.some((p) => p.id === wanted)
  // The same match as ask_project's: the id, the exact name, `<machine>/<name>`, then the name in any case
  const found = (machineProjects: readonly LinkedProject[]) =>
    matchProjects(
      wanted,
      [...all.map((p) => ({ id: p.id, name: p.name, machine: null, machineId: null })), ...machineProjects.map((p) => ({ id: p.id, name: p.name, machine: p.machine, machineId: p.machineId }))],
      { everyOne: true },
    )
  let there = reader && wanted && !exactHere ? await reader.projects({ ref: wanted }) : null
  let matched = found(there?.projects ?? [])
  if (reader && there && !matched.length) {
    there = await reader.projects({ ref: wanted, anyDown: true, prior: there })
    matched = found(there.projects)
  }
  const local = matched.flatMap((m) => all.filter((p) => m.machineId === null && p.id === m.id))
  const remote = matched.flatMap((m) => (there?.projects ?? []).filter((p) => m.machineId !== null && p.id === m.id))
  const missing = there && !matched.length ? awayFor(wanted, there.away, there.machines.map((m) => m.machineId)) : []
  // Named with its machine, which is down: refused as ask_project refuses it
  const [down] = missing
  if (down && missing.length === 1 && (wanted.includes('/') || wanted.startsWith(`${down.machineId}.`))) return { ok: false, error: awayRefusal(down.machine, down.why, `"${wanted}" cannot be created there`) }
  if (missing.length) return { ok: false, error: `${noProjectNamed(wanted, [])} Not asked, and its projects may be missing: ${missing.map((a) => `${a.machine} (${a.why})`).join(', ')}.` }
  if (local.length + remote.length > 1) {
    // One name on two machines: guessing would start the work on the wrong disk. A machine that cannot be asked just
    // now counts too (`away`): its project may be the one meant
    const named = [...local.map((p) => `${p.name} [${p.id}] on this computer`), ...remote.map((p) => `${p.name} [${p.id}] on ${p.machine}${p.away ? ` (which ${awayPhrase(p.away)})` : ''}`)]
    return { ok: false, error: `More than one project is called that; give its id: ${named.join('; ')}` }
  }
  const [one] = remote
  // Found only from the mirror: refused now, rather than a create sent over a link that did not answer a list
  if (one?.away) return { ok: false, error: `${one.name} [${one.id}] is on ${one.machine}, which ${awayPhrase(one.away)}. ${tryAgainAfter(one.away)}` }
  if (one) return { ok: true, there: one }
  const [mine] = local
  if (mine) return { ok: true, here: mine }
  if (!wanted) return { ok: false, error: 'Specify a project (name or id)' }
  // Each as it is given back: a linked machine's by `<machine>/<name>`
  const names = [...all.map((p) => p.name), ...(there?.projects ?? []).map((p) => `${p.machine}/${p.name}`)]
  const like = namesLike(names, wanted)
  return { ok: false, error: noProjectNamed(wanted, like), like }
}

/** The names like `ref`, best first, for a refusal: none is named it exactly */
export function namesLike(names: readonly string[], ref: string): string[] {
  // Each part of the name on its own, so a project named like any of them is offered
  return find(ref.split(/[^\p{L}\p{N}]+/u).filter(Boolean), names, (n) => [n], 5)
}

/** Why no project was found by `ref`, with a line for each project named like it (W24) */
export const noProjectNamed = (ref: string, like: readonly string[]) =>
  `no project is named ${trustedJsonText(ref)}.${like.length ? ` Projects with similar names:\n${like.map((l) => `- ${l}`).join('\n')}` : ''}`
