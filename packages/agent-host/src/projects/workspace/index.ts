import { gitBranchPr } from './git-pr.js'
import { ProjectFiles } from './project-files.js'
import type { ProjectWorkspace, WorkspaceDeps } from './port.js'

export type { BranchPr, ProjectFiles, ProjectFilesHost, ProjectWorkspace, WorkspaceDeps } from './port.js'
export { DECLARATIONS } from './rpc.js'

export function wire(deps: WorkspaceDeps): ProjectWorkspace {
  return { files: new ProjectFiles(deps.host), branchPr: gitBranchPr }
}
