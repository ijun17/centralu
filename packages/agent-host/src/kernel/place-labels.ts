import type { ExternalAppInfo, ProjectInfo } from '@cc/protocol'
import { projectLabel, projectShortId } from './session-ref.js'
import { plainQuoted } from './tool-answers.js'

export const shown = (name: string): string => plainQuoted(name)

export const shownPath = (path: string): string => plainQuoted(path)

export function whereText(p: { machine?: string | null }, machines: ReadonlyMap<string, string>): string {
  return p.machine ? ` on the linked machine ${shown(machines.get(p.machine) ?? p.machine)}` : ''
}

export function projectPlace(p: Pick<ProjectInfo, 'id' | 'name' | 'machine'>, machines: ReadonlyMap<string, string>): string {
  return `${projectLabel(p)}${whereText(p, machines)}`
}

export function appPlaceLabel(a: ExternalAppInfo, all: { projects: readonly Pick<ProjectInfo, 'id' | 'name'>[]; machines: ReadonlyMap<string, string> }): string {
  const title = a.name?.trim() ? a.name : a.appId
  const project = a.projectId ? all.projects.find((p) => p.id === a.projectId) : undefined
  const home = a.projectId ? (project ? `of the project ${shown(project.name)}` : `of the project (${projectShortId({ id: a.projectId })})`) : 'in the user folder'
  return `${shown(title)} (id ${shown(a.appId)}) ${home}${whereText(a, all.machines)}`
}
