import type {
  GitBranch,
  GitCommit,
  GitDiff,
  GitFileStatus,
} from '@cc/protocol/client'

export interface GitPort {
  status(projectId: string): Promise<GitFileStatus[]>
  diff(projectId: string, path: string, staged?: boolean): Promise<GitDiff>
  log(projectId: string, limit?: number): Promise<GitCommit[]>
  commitDetail(projectId: string, sha: string): Promise<{ files: string[]; diff: string; truncated: boolean }>
  branches(projectId: string): Promise<GitBranch[]>
  ignoredEntries(projectId: string): Promise<{ path: string; bytes: number | null }[]>
  checkout(projectId: string, branch: string, dryRun?: boolean): Promise<{ ok: boolean; conflicts: string[]; message?: string; cancelled?: true }>
  stage(projectId: string, paths: string[], unstage?: boolean): Promise<void>
  commit(projectId: string, message: string): Promise<{ ok: boolean; message?: string; cancelled?: true }>
  push(projectId: string): Promise<{ ok: boolean; message?: string; cancelled?: true }>
  cancel(projectId: string): Promise<{ cancelled: boolean }>
}
