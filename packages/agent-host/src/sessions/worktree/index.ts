import { errorMessage } from '@cc/protocol'
import type { SessionWorktree, WorktreeDeps } from './port.js'
import { repairWorktreeRecoveryRemovals, stageWorktreeRecoveryRemoval, worktreeRecoveryBytes } from './worktree-recovery.js'
import { WorktreeSessions } from './worktree-sessions.js'

export type { ForkBase, SessionWorktree, WorktreeDeps, WorktreeHost, WorktreeStatus } from './port.js'
export { DECLARATIONS } from './rpc.js'

/** A session's worktree and its recovery snapshots, built once for the host (docs/architecture.md §2) */
export function wire(deps: WorktreeDeps): SessionWorktree {
  const worktrees = new WorktreeSessions(deps.host, deps.modules)
  const module: SessionWorktree = {
    worktrees,
    // Each a call through the module's export, read when called, as the purge and the start called it before
    stageWorktreeRecoveryRemoval: (sessionId) => stageWorktreeRecoveryRemoval(sessionId),
    worktreeRecoveryBytes: (sessionId) => worktreeRecoveryBytes(sessionId),
    sweepAtStart: (trashed) => {
      swept = worktrees.sweepLeftoverWorktrees().catch((e: Error) => console.error(`[worktree] the sweep of leftover worktrees stopped: ${e.message}`))
      repaired = repairWorktreeRecoveryRemovals(trashed).catch((e) => console.error(`[archive] recovery folders left by an interrupted purge were not repaired: ${errorMessage(e)}`))
    },
    get swept() {
      return swept
    },
    get repaired() {
      return repaired
    },
  }
  let swept: Promise<void> = Promise.resolve()
  let repaired: Promise<void> = Promise.resolve()
  return module
}
