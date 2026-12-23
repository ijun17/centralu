import type { WorktreeHost, WorktreeOwn, WorktreeSessions } from './worktree-sessions.js'
import type { StagedRemoval } from '../ports.js'
import type { SessionsModules } from '../other-modules.js'

export type { ForkBase, WorktreeHost, WorktreeStatus } from './worktree-sessions.js'

export type SessionWorktree = {
  readonly root: string
  readonly worktrees: Pick<WorktreeSessions, 'createWorktree' | 'discardNewWorktree' | 'sweepLeftoverWorktrees' | 'worktreeCleanup' | 'worktreeCleanupBlocks' | 'worktreeStatus'>
  stageWorktreeRecoveryRemoval(sessionId: string): Promise<StagedRemoval>
  worktreeRecoveryBytes(sessionId: string): Promise<number>
  sweepAtStart(trashed: (sessionId: string) => boolean): void
  readonly swept: Promise<void>
  readonly repaired: Promise<void>
}

export type WorktreeDeps = { readonly host: WorktreeHost; readonly own: () => WorktreeOwn; readonly modules: () => SessionsModules }
