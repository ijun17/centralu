import type { ProjectFiles } from './workspace/port.js'
import type { SessionCore } from '../sessions/port.js'
import type { ProjectRegistry } from './project-registry.js'

/** What deleting a project reaches: its sessions, the archive and the apps typed here, as the projects module imports neither */
export type ProjectDeletionHost = Pick<SessionCore, 'emit' | 'meta' | 'store'> & {
  /** `SessionTrash.trashWithProject`: a session archived as its project goes */
  trashWithProject: (sessionId: string) => Promise<void>
  /** A deleted project's apps' secrets let go (`AppRuntime.forgetProject`); nothing without the app runtime */
  forgetProjectApps: (projectId: string) => void
}

/**
 * Deletes a project (a delete, not an unregister). Its folder is left alone: the shell moves it to the OS trash first, as only
 * this row knows the path, and nothing is deleted when archiving a session fails. Its sessions go to the session archive (#204)
 * through `trashWithProject`, leaves first (#69 refuses a parent with children), which stops each process and tells the windows;
 * their conversation files and worktrees stay even when the trash is emptied, as nobody was asked about them.
 */
export class ProjectDeletion {
  constructor(
    private readonly host: ProjectDeletionHost,
    /** This module's own registry and files */
    private readonly projects: { readonly registry: Pick<ProjectRegistry, 'projectRow'>; readonly files: Pick<ProjectFiles, 'forgetProject'> },
  ) {}

  async deleteProject(projectId: string): Promise<void> {
    // Mail its sessions sent or were sent goes with them (§7.7)
    const mine = [...this.host.meta.values()].filter((s) => s.projectId === projectId)
    const leavesFirst = [...mine].sort(
      (a, b) => Number(!!b.parentSessionId) - Number(!!a.parentSessionId),
    )
    for (const s of leavesFirst) await this.host.trashWithProject(s.id).catch(() => {})
    const row = this.projects.registry.projectRow(projectId)
    const root = row?.path
    this.host.store.trash.deleteProject(projectId)
    // Every window but the caller's reads the projects again, and so does a hub this machine is linked to (#2330): it kept the row
    if (row) this.host.emit({ type: 'projects_changed' })
    // Its apps' secrets too, as their grants above (#1141): a project id is never reused, so nobody could read them again
    this.host.forgetProjectApps(projectId)
    // What was held for the project's folder goes with it (#392): its watchers and its `@` file index
    this.projects.files.forgetProject(projectId, root)
  }
}
