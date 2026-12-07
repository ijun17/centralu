import { declare, ack, type Declaration } from '../../rpc/declare.js'
import type { WholeHostContext } from '../../rpc/whole-host.js'
import { session, project } from '../../links/routes.js'

/** The RPC methods of sessions/worktree (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

export const DECLARATIONS: readonly Declaration<WholeHostContext>[] = [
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
