import { HousekeepingFlow } from './housekeeping-flow.js'
import { SessionTrash } from './session-trash.js'
import { star } from './starred.js'
import { TrashFlow } from './trash-flow.js'
import { windowCalls } from '../window-rpc.js'
import type { ArchiveDeps, SessionArchive } from './port.js'

export type { ArchiveCommands, ArchiveDeps, ArchiveTexts, EmptyFailure, HousekeepingFlow, HousekeepingMethod, HousekeepingTexts, SessionArchive, TrashMethod } from './port.js'
export { DECLARATIONS } from './rpc.js'

export function wire(deps: ArchiveDeps): SessionArchive {
  const trash = new SessionTrash(deps.host, deps.own, deps.modules)
  const trashFlow = new TrashFlow(deps.host, deps.own, trash)
  return {
    archive: (sessionId, worktree) => trashFlow.archive(sessionId, worktree),
    purgeSession: (sessionId) => trash.purgeSession(sessionId),
    archived: () => trash.listTrash(),
    star: (sessionId, on) => star(deps.host, sessionId, on),
    asking: (askHost, rpc) => new TrashFlow({ archiveTexts: deps.host.archiveTexts, meta: new Map(), window: () => windowCalls(rpc) }, () => ({ cards: { hostCards: { askHost } } })),
    trash,
    trashFlow,
    housekeepingFlow: new HousekeepingFlow(deps.housekeepingTexts, deps.host, deps.modules),
  }
}
