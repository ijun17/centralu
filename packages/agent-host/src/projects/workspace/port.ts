import type { gitBranchPr } from './git-pr.js'
import type { ProjectFiles, ProjectFilesHost } from './project-files.js'

export type { BranchPr } from './git-pr.js'
export type { ProjectFiles, ProjectFilesHost }

/** A project's git panel and files, and a branch's pull request, as projects and the assembly take them (docs/architecture.md §2) */
export type ProjectWorkspace = {
  readonly files: ProjectFiles
  /** A branch's pull request, by the forge's CLI (`gitBranchPr`) */
  readonly branchPr: typeof gitBranchPr
}

export type WorkspaceDeps = { readonly host: ProjectFilesHost }
