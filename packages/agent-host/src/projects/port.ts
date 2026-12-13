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

export type { FolderRefused, ProjectCreationTexts } from './project-creation.js'
export type { ProjectFindTexts, Projects } from './project-find.js'
export type { ProjectChoice, ProjectLookupTexts } from './project-lookup.js'
export type { ProjectRegistryTexts } from './project-registry.js'
export type { ApprovalRuleRow, LimitValue, RuleOwners, TrustMethod, TrustTexts } from './trust-flow.js'
export type { ProjectCreation, ProjectCreationHost, ProjectDeletion, ProjectDeletionHost, ProjectRegistry, ProjectRegistryHost, TrustFlow, TrustFlowHost }

export type SessionProjects = {
  readonly registry: ProjectRegistry
  readonly creation: ProjectCreation
  readonly deletion: ProjectDeletion
  readonly trust: TrustFlow
  readonly files: ProjectWorkspace['files']
  readonly branchPr: ProjectWorkspace['branchPr']
  readonly listedProject: typeof listedProject
  readonly projectNamed: typeof projectNamed
  readonly matchProjects: typeof matchProjects
  readonly projectsHome: typeof projectsHome
  readonly readProjects: typeof readProjects
  readonly findProject: typeof findProject
}

export type DeleteOutlook = (projectId: string) => Promise<'stays' | 'may_move' | 'around_may_move' | 'unsure'>

export type ProjectsDeps = {
  readonly host: ProjectRegistryHost & ProjectCreationHost & ProjectDeletionHost & TrustFlowHost
  readonly apps: () => ProjectApps
  readonly files: Omit<ProjectFilesHost, 'rootOf' | 'trusted'>
}
