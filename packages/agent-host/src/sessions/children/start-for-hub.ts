import { randomUUID } from 'node:crypto'
import type { StartForHubParams } from '@cc/protocol'
import type { SessionsModules } from '../other-modules.js'
import type { StartingHub } from '../session-start.js'
import type { StartTexts } from '../start-facts.js'
import { agentBranch } from '../start-agent.js'
import type { SessionWorktree } from '../sub-modules.js'
import type { AgentSeat, AgentStarted, AgentStartFlow } from './start-agent-flow.js'

export type StartForHubDeps = {
  readonly flow: AgentStartFlow
  readonly startTexts: StartTexts
  readonly own: () => { readonly worktree: Pick<SessionWorktree, 'folders' | 'worktrees'> }
  readonly modules: () => Pick<SessionsModules, 'projects'>
}

type Place = Extract<StartForHubParams['where'], { place: unknown }>['place']

export async function startForHub(deps: StartForHubDeps, hub: StartingHub, p: StartForHubParams, wanted?: AbortSignal): Promise<AgentStarted> {
  const { where, asked, caller, level, startTexts } = p
  const by = { fromHub: { startTexts }, startedByHub: hub, ...(level !== undefined ? { level } : {}) }
  const { registry } = deps.modules().projects
  const at =
    'place' in where
      ? { settings: where.place.settings, seat: placeSeat(deps, hub, where.place, by, wanted) }
      : {
          settings: deps.flow.settingsOf(where.projectId),
          seat: { ready: async () => ({ session: { ...by, projectId: where.projectId, cwd: registry.cwdOf(where.projectId) } }) },
        }
  return deps.flow.start({ caller, asked, ...at })
}

function placeSeat(deps: StartForHubDeps, hub: StartingHub, place: Place, by: object, wanted: AbortSignal | undefined): AgentSeat {
  const { creation } = deps.modules().projects
  let path: string | null = null
  return {
    branch: async (basis) => ({ branch: agentBranch(basis, randomUUID()) }),
    ready: async (branch = '') => {
      const made = await creation.makePlace(hub, { ...place, branch })
      path = made.path
      const setupProblems = await deps.own().worktree.worktrees.setUp(null, { path: made.path, branch }, made.id, true)
      wanted?.throwIfAborted()
      path = null
      return {
        session: { ...by, projectId: made.id, cwd: made.path, inWorktree: { path: made.path, branch, base: made.forkedAt }, setupProblems },
        note: deps.startTexts.placeNote({ git: place.git, branch, base: made.base, ...(place.callerBranch && !made.fromCaller ? { notPushed: place.callerBranch } : {}) }),
      }
    },
    undo: async () => path && deps.own().worktree.folders.endUnowned(path, 'delete'),
  }
}
