import type { ExternalAppInfo, ProjectInfo } from '@cc/protocol'
import { projectLabel, projectShortId } from './session-ref.js'
import { plainQuoted } from './tool-answers.js'

/*
 * How a project or an app is named, the same on the person's card and in an agent's answer: one definition for both, below the
 * sessions module and the MCP module
 */

/** A name as one quoted line (`plainQuoted`) */
export const shown = (name: string): string => plainQuoted(name)

/** A path as one quoted line, whole: a path cut short names another place */
export const shownPath = (path: string): string => plainQuoted(path, Infinity)

/** Where a project or app is, when it is not on this computer */
export function whereText(p: { machine?: string | null }, machines: ReadonlyMap<string, string>): string {
  return p.machine ? ` on the linked machine ${shown(machines.get(p.machine) ?? p.machine)}` : ''
}

/** `web-shop (p_3f2a91c0)` and where it is, with the short id a project lookup takes back */
export function projectPlace(p: Pick<ProjectInfo, 'id' | 'name' | 'machine'>, machines: ReadonlyMap<string, string>): string {
  return `${projectLabel(p)}${whereText(p, machines)}`
}

/** An app as one name: its title and id, and the project or user folder it is in */
export function appLabel(a: ExternalAppInfo, all: { projects: readonly Pick<ProjectInfo, 'id' | 'name'>[]; machines: ReadonlyMap<string, string> }): string {
  const title = a.name?.trim() ? a.name : a.appId
  const project = a.projectId ? all.projects.find((p) => p.id === a.projectId) : undefined
  const home = a.projectId ? (project ? `of the project ${shown(project.name)}` : `of the project (${projectShortId({ id: a.projectId })})`) : 'in the user folder'
  return `${shown(title)} (id ${shown(a.appId)}) ${home}${whereText(a, all.machines)}`
}
