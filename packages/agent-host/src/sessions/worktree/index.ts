import type { SessionWorktree, WorktreeDeps } from './port.js'
import { repairWorktreeRecoveryRemovals, stageWorktreeRecoveryRemoval, worktreeRecoveryBytes } from './worktree-recovery.js'
import { WorktreeSessions } from './worktree-sessions.js'

export type { ForkBase, SessionWorktree, WorktreeDeps, WorktreeHost, WorktreeStatus } from './port.js'
export { DECLARATIONS } from './rpc.js'

/** A session's worktree and its recovery snapshots, built once for the host (docs/architecture.md §2) */
export function wire(deps: WorktreeDeps): SessionWorktree {
  return {
    worktrees: new WorktreeSessions(deps.host),
    // Each a call through the module's export, read when called, as the purge and the start called it before
    stageWorktreeRecoveryRemoval: (sessionId) => stageWorktreeRecoveryRemoval(sessionId),
    worktreeRecoveryBytes: (sessionId) => worktreeRecoveryBytes(sessionId),
    repairWorktreeRecoveryRemovals: (trashed) => repairWorktreeRecoveryRemovals(trashed),
  }
}
