import type { WorktreeHost, WorktreeSessions } from './worktree-sessions.js'
import type { StagedRemoval } from '../ports.js'

export type { ForkBase, WorktreeHost } from './worktree-sessions.js'

/** A worktree session's worktree as the delete dialog reads it (`agents.worktreeStatus`) */
export type WorktreeStatus = { path: string; branch: string; dirty: boolean; changedFiles: number; more?: true; unknown?: true }

/** A session's worktree and its recovery snapshots (docs/architecture.md §2), as the other modules take them from `wire()` */
export type SessionWorktree = {
  /** A worktree made for a new session, taken away when its start fails, swept at start, and held while it is removed */
  readonly worktrees: Pick<WorktreeSessions, 'createWorktree' | 'discardNewWorktree' | 'sweepLeftoverWorktrees' | 'worktreeCleanup' | 'worktreeCleanupBlocks'>
  /** A purge's removal of a session's recovery snapshots, staged before its rows go: `commit` once they are gone, `abort` when that failed */
  stageWorktreeRecoveryRemoval(sessionId: string): Promise<StagedRemoval>
  /** How much one session's recovery snapshots take */
  worktreeRecoveryBytes(sessionId: string): Promise<number>
  /** At start, before anything reads the folder: what a purge interrupted by a crash left, put back or deleted */
  repairWorktreeRecoveryRemovals(trashed: (sessionId: string) => boolean): Promise<void>
}

/** What the module is built from: the session manager's members it reaches, read when used */
export type WorktreeDeps = { readonly host: WorktreeHost }
