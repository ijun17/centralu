import type { gitBranchPr } from './git-pr.js'
import type { ProjectFiles, ProjectFilesHost } from './project-files.js'

export type { BranchPr } from './git-pr.js'
export type { ProjectFiles, ProjectFilesHost }

export type ProjectWorkspace = {
  readonly files: ProjectFiles
  readonly branchPr: typeof gitBranchPr
}

export type WorkspaceDeps = { readonly host: ProjectFilesHost }
