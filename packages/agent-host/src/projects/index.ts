import { listedProject } from './listed-project.js'
import { ProjectCreation } from './project-creation.js'
import { ProjectDeletion } from './project-deletion.js'
import { projectsHome } from './project-folder.js'
import { findProject, readProjects } from './project-find.js'
import { projectNamed } from './project-lookup.js'
import { matchProjects } from './project-match.js'
import { ProjectRegistry } from './project-registry.js'
import { TrustFlow } from './trust-flow.js'
import { wire as wireWorkspace } from './workspace/index.js'
import type { ProjectsDeps, SessionProjects } from './port.js'

export type {
  ApprovalRuleRow, FolderRefused, LimitValue, ProjectChoice, ProjectCreation, ProjectCreationHost, ProjectCreationTexts, ProjectDeletion, ProjectDeletionHost,
  ProjectFindTexts, ProjectLookupTexts, ProjectRegistry, ProjectRegistryHost, ProjectRegistryTexts, ProjectsDeps, Projects, RuleOwners, SessionProjects, TrustAnswer, TrustFlow, TrustFlowHost,
  TrustRequest, TrustTexts,
} from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The projects, built once for the host (docs/architecture.md §2) */
export function wire(deps: ProjectsDeps): SessionProjects {
  const registry = new ProjectRegistry(deps.host)
  const workspace = wireWorkspace({ host: { ...deps.files, rootOf: (projectId) => registry.cwdOf(projectId), trusted: (projectId) => registry.projectTrusted(projectId) } })
  return {
    registry,
    creation: new ProjectCreation(deps.host),
    deletion: new ProjectDeletion(deps.host),
    trust: new TrustFlow(deps.host),
    files: workspace.files,
    branchPr: workspace.branchPr,
    listedProject,
    projectNamed,
    matchProjects,
    projectsHome,
    readProjects,
    findProject,
  }
}
