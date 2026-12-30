import { errorMessage } from '@cc/protocol'
import type { SessionWorktree, WorktreeDeps } from './port.js'
import { repairWorktreeRecoveryRemovals, stageWorktreeRecoveryRemoval, worktreeRecoveryBytes } from './worktree-recovery.js'
import { SessionFolders } from './session-folder.js'
import { WorktreeSessions } from './worktree-sessions.js'

export type { FolderEnd, ForkBase, SessionWorktree, WorktreeDeps, WorktreeStatus } from './port.js'
export { DECLARATIONS } from './rpc.js'

export function wire(deps: WorktreeDeps): SessionWorktree {
  const worktrees = new WorktreeSessions(deps.host, deps.own, deps.modules)
  const folders = new SessionFolders(deps, worktrees)
  const module: SessionWorktree = {
    root: deps.host.worktreeRoot,
    worktrees,
    folders,
    stageWorktreeRecoveryRemoval: (sessionId) => stageWorktreeRecoveryRemoval(sessionId),
    worktreeRecoveryBytes: (sessionId) => worktreeRecoveryBytes(sessionId),
    sweepAtStart: (trashed) => {
      unstarted = worktrees.unstarted.ids()
      places = deps.host.store.projects.listProjects().filter((p) => folders.madeFor(p.path)?.id === p.id).map((p) => p.path)
      repaired = repairWorktreeRecoveryRemovals(trashed).catch((e) => console.error(`[archive] recovery folders left by an interrupted purge were not repaired: ${errorMessage(e)}`))
    },
    sweepLeftovers: () => worktrees.leftovers.sweep().catch((e: unknown) => console.error(`[worktree] the sweep of leftover worktrees stopped: ${errorMessage(e)}`)),
    removeUnstarted: async () => {
      await worktrees.unstarted.remove(unstarted.splice(0))
      for (const path of places.splice(0)) await folders.endUnowned(path)
    },
    get repaired() {
      return repaired
    },
  }
  let unstarted: string[] = []
  let places: string[] = []
  let repaired: Promise<void> = Promise.resolve()
  return module
}
