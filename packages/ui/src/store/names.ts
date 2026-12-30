import { sidebarProjectOf } from '@cc/protocol/client'

export function appTitleOf(app: { name?: string | null; appId: string }): string {
  return app.name ?? app.appId
}

export function projectLabelOf(projects: Readonly<Record<string, { name: string }>>, projectId: string | null): string {
  return (projectId ? projects[projectId]?.name : 'Assistant') ?? ''
}

export const worksInProjectFolder = (session: { worktree?: { path: string } | null }, project: { path: string } | undefined): boolean => !session.worktree || session.worktree.path === project?.path

export function machineNameOf(machines: Readonly<Record<string, { name: string }>>, machine: string): string {
  return machines[machine]?.name ?? machine
}

export function sessionNameOf(machines: Readonly<Record<string, { name: string }>>, session: { name: string; machine?: string | null }): string {
  return session.machine ? `${session.name} on ${machineNameOf(machines, session.machine)}` : session.name
}

export function projectMachineOf(projects: Readonly<Record<string, Placed>>, projectId: string | null | undefined): string | null {
  return projectId ? (blockProjectOf(projects, projectId)?.machine ?? null) : null
}

type Placed = { machine?: string | null; placeOf?: { hubId: string; projectId: string } }

export function sidebarProjectIdOf(projects: Readonly<Record<string, Placed>>, projectId: string): string {
  const project = projects[projectId]
  const placeOf = project?.placeOf
  return placeOf ? sidebarProjectOf(`places:${project.machine ?? ''}:${placeOf.hubId}:${placeOf.projectId}`, placeOf.projectId, (id) => !!projects[id]) : projectId
}

export function blockProjectIds(projects: Readonly<Record<string, Placed>>): string[] {
  const ids = Object.keys(projects)
  return [...new Set(ids.map((id) => sidebarProjectIdOf(projects, id)).filter((block, at) => block === ids[at] || !projects[block]))]
}

export function blockProjectOf<P extends Placed>(projects: Readonly<Record<string, P>>, block: string): P | undefined {
  return projects[block] ?? projects[Object.keys(projects).find((id) => sidebarProjectIdOf(projects, id) === block) ?? '']
}

export const INBOX_HOLDS = 'Approvals, questions, errors and mail from your agents'
