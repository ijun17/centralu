import { declare, ack, type Declaration } from '../../rpc/declare.js'
import type { WorktreeStatus } from './port.js'
import { session, project } from '../../links/routes.js'

/** The RPC methods of sessions/worktree (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

/** What the handlers reach: the manager's worktree status, and the project's trunk */
type WorktreeContext = {
  mgr: {
    worktreeStatus(sessionId: string): Promise<WorktreeStatus | null>
    /** `ProjectRegistry.setWorktreeTrunk`, typed here: project-registry.ts imports back into this module */
    readonly projectRegistry: { setWorktreeTrunk(projectId: string, baseBranch: string): Promise<void> }
  }
}

export const DECLARATIONS: readonly Declaration<WorktreeContext>[] = [
  declare('agents.worktreeStatus', {
    rights: 'everyday',
    route: session(),
    handler: async (p, { mgr }) => mgr.worktreeStatus(p.sessionId),
  }),
  declare('worktrees.setTrunk', {
    rights: 'everyday',
    route: project(),
    handler: async ({ projectId, baseBranch }, { mgr }) => ack(await mgr.projectRegistry.setWorktreeTrunk(projectId, baseBranch)),
  }),
]
