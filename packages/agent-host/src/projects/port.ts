import type { listedProject } from './listed-project.js'
import type { ProjectCreation, ProjectCreationHost } from './project-creation.js'
import type { ProjectDeletion, ProjectDeletionHost } from './project-deletion.js'
import type { projectsHome } from './project-folder.js'
import type { findProject, readProjects } from './project-find.js'
import type { projectNamed } from './project-lookup.js'
import type { matchProjects } from './project-match.js'
import type { ProjectRegistry, ProjectRegistryHost } from './project-registry.js'
import type { ProjectApps, TrustFlow, TrustFlowHost } from './trust-flow.js'
import type { ProjectFilesHost, ProjectWorkspace } from './workspace/port.js'

export type { FolderAdded, FolderRefused, ProjectCreationTexts, ProjectMade } from './project-creation.js'
export type { ProjectFindTexts, Projects } from './project-find.js'
export type { ProjectChoice, ProjectLookupTexts } from './project-lookup.js'
export type { ProjectRegistryTexts } from './project-registry.js'
export type { AgentLimitChanges, ApprovalRuleRow, LimitValue, RuleOwners, TrustAnswer, TrustMethod, TrustTexts } from './trust-flow.js'
export type { ProjectCreation, ProjectCreationHost, ProjectDeletion, ProjectDeletionHost, ProjectRegistry, ProjectRegistryHost, TrustFlow, TrustFlowHost }

/** The projects as the core and the assembly take them (docs/architecture.md §2): today's classes and helpers, by their names */
export type SessionProjects = {
  /** The registered projects: rows, folders, trust, `ProjectInfo` and the settings kept on them */
  readonly registry: ProjectRegistry
  /** A project added or made here, and the Assistant's create_project */
  readonly creation: ProjectCreation
  /** Deleting a project: its sessions to the archive, then its row, apps and folder watchers */
  readonly deletion: ProjectDeletion
  /** The Assistant's trust commands */
  readonly trust: TrustFlow
  readonly files: ProjectWorkspace['files']
  readonly branchPr: ProjectWorkspace['branchPr']
  readonly listedProject: typeof listedProject
  readonly projectNamed: typeof projectNamed
  readonly matchProjects: typeof matchProjects
  readonly projectsHome: typeof projectsHome
  /** The window's lists of projects and machines, and a project in them by the words the model gives (the Assistant's commands) */
  readonly readProjects: typeof readProjects
  readonly findProject: typeof findProject
}

/** What deleting a project may do to its folder (#1301, `UserAppAdoption.outlook`) */
export type DeleteOutlook = (projectId: string) => Promise<'stays' | 'may_move' | 'around_may_move' | 'unsure'>

/** `files`: the workspace's host but for the folder and trust, which the registry answers */
export type ProjectsDeps = {
  readonly host: ProjectRegistryHost & ProjectCreationHost & ProjectDeletionHost & TrustFlowHost
  /** The apps module's port, read when used: the apps are wired after the projects */
  readonly apps: () => ProjectApps
  readonly files: Omit<ProjectFilesHost, 'rootOf' | 'trusted'>
}
