import type { ProjectInfo, MachineInfo } from '@cc/protocol'
import { projectShortId } from '../kernel/session-ref.js'
import { projectPlace } from '../kernel/place-labels.js'
import type { WindowCalls } from '../sessions/window-rpc.js'

/**
 * How the Assistant's commands find a project by the words the model gives (#1219): the window's own lists (`projects.list`,
 * `machines.list`) and the refusals that name the way to list them. The trust, housekeeping and app upkeep commands read it,
 * so one name means the same thing to all of them. A start names its project through `projectNamed` instead (project-lookup.ts)
 */

/** The projects and machines as the window reads them, for naming and finding a project */
export type Projects = { projects: ProjectInfo[]; machines: Map<string, string>; away: string[] | null }

export async function readProjects(call: WindowCalls<'projects.list' | 'machines.list'>): Promise<Projects> {
  const [projects, machines] = await Promise.all([call('projects.list', {}), call('machines.list', {}).catch(() => null)])
  return {
    projects,
    machines: new Map((machines ?? []).map((m: MachineInfo) => [m.id, m.name])),
    // null: the linked machines could not be read, so whether a list is complete is not known either
    away: machines ? machines.filter((m) => m.status !== 'connected').map((m) => m.name) : null,
  }
}

/** A project lookup's refusals, which the MCP module words (tools/centralu/words.ts) */
export type ProjectFindTexts = {
  noProjectArg: string
  projectsCalled(want: string, places: readonly string[]): string
  noProjectCalled(want: string): string
}

/** The project an argument names: its id, or its name when exactly one project has it */
export function findProject(all: Projects, named: string, texts: ProjectFindTexts): { project: ProjectInfo } | { error: string } {
  const want = named.trim()
  if (!want) return { error: texts.noProjectArg }
  const byId = all.projects.find((p) => p.id === want || projectShortId(p) === want.toLowerCase())
  if (byId) return { project: byId }
  const byName = all.projects.filter((p) => p.name.trim().toLowerCase() === want.toLowerCase())
  const only = byName[0]
  if (byName.length === 1 && only) return { project: only }
  if (byName.length > 1) {
    return { error: texts.projectsCalled(want, byName.map((p) => projectPlace(p, all.machines))) }
  }
  return { error: texts.noProjectCalled(want) }
}
