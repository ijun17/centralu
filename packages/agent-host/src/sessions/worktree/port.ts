import type { WorktreeHost, WorktreeOwn, WorktreeSessions } from './worktree-sessions.js'
import type { SessionFolders } from './session-folder.js'
import type { StagedRemoval } from '../ports.js'
import type { SessionsModules } from '../other-modules.js'

export type { ForkBase } from './worktree-sessions.js'
export type { FolderEnd, WorktreeStatus } from './session-folder.js'

export type SessionWorktree = {
  readonly root: string
  readonly worktrees: Pick<WorktreeSessions, 'beingRemoved' | 'createWorktree' | 'discardNewWorktree' | 'unstarted' | 'holdingFolder' | 'setUp' | 'worktreeCleanup' | 'worktreeCleanupBlocks'>
  readonly folders: Pick<SessionFolders, 'end' | 'endUnowned' | 'inUse' | 'madeFor' | 'status' | 'users'>
  stageWorktreeRecoveryRemoval(sessionId: string): Promise<StagedRemoval>
  worktreeRecoveryBytes(sessionId: string): Promise<number>
  sweepAtStart(trashed: (sessionId: string) => boolean): void
  sweepLeftovers(): Promise<void>
  removeUnstarted(): Promise<void>
  readonly repaired: Promise<void>
}

export type WorktreeDeps = { readonly host: WorktreeHost; readonly own: () => WorktreeOwn; readonly modules: () => SessionsModules }
