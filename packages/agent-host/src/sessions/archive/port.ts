import type { ChangeAsker } from '../change-card.js'
import type { ArchiveHere } from '../ports.js'
import type { WindowRpc } from '../window-rpc.js'
import type { HousekeepingFlow, HousekeepingFlowHost, HousekeepingMethod, HousekeepingTexts } from './housekeeping-flow.js'
import type { SessionTrash, SessionTrashHost } from './session-trash.js'
import type { StarHost } from './starred.js'
import type { ArchiveTexts, EmptyFailure, TrashFlow, TrashFlowHost, TrashMethod } from './trash-flow.js'
import type { SessionsModules } from '../other-modules.js'

export type { ArchiveTexts, EmptyFailure, HousekeepingFlow, HousekeepingMethod, HousekeepingTexts, TrashMethod }

/** The session archive's commands with their answers worded: the Assistant's, and the purge-only flow of a host request */
export type ArchiveCommands = Pick<TrashFlow, 'list' | 'restoreSteps' | 'archiveSteps' | 'deleteArchived' | 'emptyArchive'>

/** The session archive, the purge and the person's star (docs/architecture.md §2), as the other modules take them from `wire()` */
export type SessionArchive = {
  /** The one archive of a session, for every caller that words the outcome itself (the sessions port's archive) */
  archive(sessionId: string): Promise<ArchiveHere>
  /** Deletes an archived session for good (`SessionTrash.purgeSession`, whose name guard/purge-callers follows) */
  purgeSession(sessionId: string): Promise<void>
  /** What the session archive holds */
  archived(): ReturnType<SessionTrash['listTrash']>
  /** The person's star on a session; the same twice changes nothing */
  star(sessionId: string, on: boolean): void
  /**
   * The archive commands asking through `askHost` and calling the window through `rpc`: a host request's card and its own
   * call, for the window's own purge commands, which name no calling session
   */
  asking(askHost: ChangeAsker['askHost'], rpc: WindowRpc): ArchiveCommands
  readonly trash: Pick<
    SessionTrash,
    | 'archiveBusy'
    | 'archiveIfAtRest'
    | 'archiveLosses'
    | 'emptyTrash'
    | 'keptByStar'
    | 'purgeSubagentSteps'
    | 'purgeTrashedRuns'
    | 'readTrashed'
    | 'readTrashedRun'
    | 'restoreSubagentSteps'
    | 'subagentTrashed'
    | 'subagentUsage'
    | 'sweepSessionFiles'
    | 'trashSession'
    | 'trashSubagentSteps'
    | 'trashWithProject'
    | 'trashing'
  >
  /** The Assistant's session archive commands */
  readonly trashFlow: ArchiveCommands
  /** The Assistant's housekeeping and read commands */
  readonly housekeepingFlow: HousekeepingFlow
}

/** What the module is built from: the sessions' members it reaches, read when used, and the words of the housekeeping answers */
export type ArchiveDeps = {
  readonly modules: () => SessionsModules
  readonly host: SessionTrashHost & TrashFlowHost & StarHost & HousekeepingFlowHost
  readonly housekeepingTexts: HousekeepingTexts
}
