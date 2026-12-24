import { errorMessage } from '@cc/protocol'
import type { SessionWorktree, WorktreeDeps } from './port.js'
import { repairWorktreeRecoveryRemovals, stageWorktreeRecoveryRemoval, worktreeRecoveryBytes } from './worktree-recovery.js'
import { WorktreeSessions } from './worktree-sessions.js'

export type { ForkBase, SessionWorktree, WorktreeDeps, WorktreeStatus } from './port.js'
export { DECLARATIONS } from './rpc.js'

export function wire(deps: WorktreeDeps): SessionWorktree {
  const worktrees = new WorktreeSessions(deps.host, deps.own, deps.modules)
  const module: SessionWorktree = {
    root: deps.host.worktreeRoot,
    worktrees,
    stageWorktreeRecoveryRemoval: (sessionId) => stageWorktreeRecoveryRemoval(sessionId),
    worktreeRecoveryBytes: (sessionId) => worktreeRecoveryBytes(sessionId),
    sweepAtStart: (trashed) => {
      unstarted = worktrees.unstarted.ids()
      swept = worktrees.sweepLeftoverWorktrees().catch((e: Error) => console.error(`[worktree] the sweep of leftover worktrees stopped: ${e.message}`))
      repaired = repairWorktreeRecoveryRemovals(trashed).catch((e) => console.error(`[archive] recovery folders left by an interrupted purge were not repaired: ${errorMessage(e)}`))
    },
    removeUnstarted: () => worktrees.unstarted.remove(unstarted.splice(0)),
    get swept() {
      return swept
    },
    get repaired() {
      return repaired
    },
  }
  let unstarted: string[] = []
  let swept: Promise<void> = Promise.resolve()
  let repaired: Promise<void> = Promise.resolve()
  return module
}
