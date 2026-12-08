import { HousekeepingFlow } from './housekeeping-flow.js'
import { SessionTrash } from './session-trash.js'
import { star } from './starred.js'
import { TrashFlow } from './trash-flow.js'
import { windowCalls } from '../window-rpc.js'
import type { ArchiveDeps, SessionArchive } from './port.js'

export type { ArchiveCommands, ArchiveDeps, ArchiveTexts, EmptyFailure, HousekeepingAnswer, HousekeepingFlow, HousekeepingMethod, HousekeepingTexts, SessionArchive, TrashAnswer, TrashMethod } from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The session archive, the purge and the person's star, built once for the host (docs/architecture.md §2) */
export function wire(deps: ArchiveDeps): SessionArchive {
  const trash = new SessionTrash(deps.host)
  const trashFlow = new TrashFlow(deps.host, trash)
  return {
    archive: (sessionId) => trashFlow.archive(sessionId),
    purgeSession: (sessionId) => trash.purgeSession(sessionId),
    archived: () => trash.listTrash(),
    star: (sessionId, on) => star(deps.host, sessionId, on),
    asking: (askHost, rpc) => new TrashFlow({ archiveTexts: deps.host.archiveTexts, meta: new Map(), hostCards: { askHost }, window: () => windowCalls(rpc) }),
    trash,
    trashFlow,
    housekeepingFlow: new HousekeepingFlow(deps.housekeepingTexts, deps.host),
  }
}
