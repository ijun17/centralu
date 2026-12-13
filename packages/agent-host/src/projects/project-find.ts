import type { ProjectInfo, MachineInfo } from '@cc/protocol'
import { projectShortId } from '../kernel/session-ref.js'
import { projectPlace } from '../kernel/place-labels.js'
import type { WindowCalls } from '../sessions/window-rpc.js'

export type Projects = { projects: ProjectInfo[]; machines: Map<string, string>; away: string[] | null }

export async function readProjects(call: WindowCalls<'projects.list' | 'machines.list'>): Promise<Projects> {
  const [projects, machines] = await Promise.all([call('projects.list', {}), call('machines.list', {}).catch(() => null)])
  return {
    projects,
    machines: new Map((machines ?? []).map((m: MachineInfo) => [m.id, m.name])),
    away: machines ? machines.filter((m) => m.status !== 'connected').map((m) => m.name) : null,
  }
}

export type ProjectFindTexts = {
  noProjectArg: string
  projectsCalled(want: string, places: readonly string[]): string
  noProjectCalled(want: string): string
}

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
