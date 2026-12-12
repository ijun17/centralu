// Displayed names, pure so the store's own code says them as the hooks in `selectors.ts` do. One fallback per concept.
import { sidebarProjectOf } from '@cc/protocol/client'

export function appTitleOf(app: { name?: string | null; appId: string }): string {
  return app.name ?? app.appId
}

// One wording for the inbox, the palette and the message picker (#428).
export function projectLabelOf(projects: Readonly<Record<string, { name: string }>>, projectId: string | null): string {
  return (projectId ? projects[projectId]?.name : 'Assistant') ?? ''
}

export function machineNameOf(machines: Readonly<Record<string, { name: string }>>, machine: string): string {
  return machines[machine]?.name ?? machine
}

// The linked machine a project lives on, or null for this computer
export function projectMachineOf(projects: Readonly<Record<string, { machine?: string | null }>>, projectId: string | null | undefined): string | null {
  return projectId ? (projects[projectId]?.machine ?? null) : null
}

// The project whose sidebar block a project's sessions are drawn in: a place's is the project it was made of (#2677)
export function sidebarProjectIdOf(projects: Readonly<Record<string, { placeOf?: { projectId: string } }>>, projectId: string): string {
  return sidebarProjectOf(projectId, projects[projectId]?.placeOf?.projectId, (id) => !!projects[id])
}

// The projects with a block of their own, in the list's order: every one but a place drawn in its project
export function blockProjectIds(projects: Readonly<Record<string, { placeOf?: { projectId: string } }>>): string[] {
  return Object.keys(projects).filter((id) => sidebarProjectIdOf(projects, id) === id)
}
