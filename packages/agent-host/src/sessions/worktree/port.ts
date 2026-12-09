import type { WorktreeHost, WorktreeSessions } from './worktree-sessions.js'
import type { StagedRemoval } from '../ports.js'
import type { SessionsModules } from '../other-modules.js'

export type { ForkBase, WorktreeHost, WorktreeStatus } from './worktree-sessions.js'

/** A session's worktree and its recovery snapshots (docs/architecture.md §2), as the other modules take them from `wire()` */
export type SessionWorktree = {
  /** A worktree made for a new session, taken away when its start fails, swept at start, and held while it is removed */
  readonly worktrees: Pick<WorktreeSessions, 'createWorktree' | 'discardNewWorktree' | 'sweepLeftoverWorktrees' | 'worktreeCleanup' | 'worktreeCleanupBlocks' | 'worktreeStatus'>
  /** A purge's removal of a session's recovery snapshots, staged before its rows go: `commit` once they are gone, `abort` when that failed */
  stageWorktreeRecoveryRemoval(sessionId: string): Promise<StagedRemoval>
  /** How much one session's recovery snapshots take */
  worktreeRecoveryBytes(sessionId: string): Promise<number>
  /**
   * The start's sweeps, neither awaited there: worktree folders a removal left part way (#2344), listed before this host can make
   * one of its own; and recovery folders a purge moved aside and never finished with (#647), back for an entry still in the session
   * archive (`trashed`), gone otherwise
   */
  sweepAtStart(trashed: (sessionId: string) => boolean): void
  /** The start's sweep of leftover worktree folders; never rejects */
  readonly swept: Promise<void>
  /** The start's repair of recovery folders; never rejects. A purge waits for it, so it never reads the folder while it is still aside */
  readonly repaired: Promise<void>
}

/** What the module is built from: the sessions' members it reaches, read when used */
export type WorktreeDeps = { readonly host: WorktreeHost; readonly modules: () => SessionsModules }
