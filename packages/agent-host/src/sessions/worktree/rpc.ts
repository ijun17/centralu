import { declare, ack, type Declaration } from '../../rpc/declare.js'
import type { SessionWorktree } from './port.js'
import { session, project } from '../../links/routes.js'

/** The RPC methods of sessions/worktree (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

/** What the handlers reach: a session's worktree status, and the project's trunk */
type WorktreeContext = {
  readonly worktree: { readonly worktrees: Pick<SessionWorktree['worktrees'], 'worktreeStatus'> }
  /** `ProjectRegistry.setWorktreeTrunk`, typed here: project-registry.ts imports back into this module */
  readonly projects: { readonly registry: { setWorktreeTrunk(projectId: string, baseBranch: string): Promise<void> } }
}

export const DECLARATIONS: readonly Declaration<WorktreeContext>[] = [
  declare('agents.worktreeStatus', {
    rights: 'everyday',
    route: session(),
    handler: async (p, { worktree }) => worktree.worktrees.worktreeStatus(p.sessionId),
  }),
  declare('worktrees.setTrunk', {
    rights: 'everyday',
    route: project(),
    handler: async ({ projectId, baseBranch }, { projects }) => ack(await projects.registry.setWorktreeTrunk(projectId, baseBranch)),
  }),
]
