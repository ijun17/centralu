import { sidebarProjectOf } from '@cc/protocol/client'

export function appTitleOf(app: { name?: string | null; appId: string }): string {
  return app.name ?? app.appId
}

export function projectLabelOf(projects: Readonly<Record<string, { name: string }>>, projectId: string | null): string {
  return (projectId ? projects[projectId]?.name : 'Assistant') ?? ''
}

export function machineNameOf(machines: Readonly<Record<string, { name: string }>>, machine: string): string {
  return machines[machine]?.name ?? machine
}

export function projectMachineOf(projects: Readonly<Record<string, { machine?: string | null }>>, projectId: string | null | undefined): string | null {
  return projectId ? (projects[projectId]?.machine ?? null) : null
}

export function sidebarProjectIdOf(projects: Readonly<Record<string, { placeOf?: { projectId: string } }>>, projectId: string): string {
  return sidebarProjectOf(projectId, projects[projectId]?.placeOf?.projectId, (id) => !!projects[id])
}

export function blockProjectIds(projects: Readonly<Record<string, { placeOf?: { projectId: string } }>>): string[] {
  return Object.keys(projects).filter((id) => sidebarProjectIdOf(projects, id) === id)
}
