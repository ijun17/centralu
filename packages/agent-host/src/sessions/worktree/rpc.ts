import { declare, ack, type Declaration } from '../../rpc/declare.js'
import type { SessionWorktree } from './port.js'
import { session, project } from '../../links/routes.js'

type WorktreeContext = {
  readonly worktree: { readonly worktrees: Pick<SessionWorktree['worktrees'], 'worktreeStatus'> }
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
