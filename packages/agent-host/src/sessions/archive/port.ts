import type { WorktreeChoice } from '@cc/protocol'
import type { ChangeAsker } from '../change-card.js'
import type { ArchiveHere } from '../ports.js'
import type { WindowRpc } from '../window-rpc.js'
import type { HousekeepingFlow, HousekeepingFlowHost, HousekeepingMethod, HousekeepingTexts } from './housekeeping-flow.js'
import type { SessionTrash, SessionTrashHost, SessionTrashOwn } from './session-trash.js'
import type { StarHost } from './starred.js'
import type { ArchiveTexts, EmptyFailure, TrashFlow, TrashFlowHost, TrashFlowOwn, TrashMethod } from './trash-flow.js'
import type { SessionsModules } from '../other-modules.js'

export type { ArchiveTexts, EmptyFailure, HousekeepingFlow, HousekeepingMethod, HousekeepingTexts, TrashMethod }

export type ArchiveCommands = Pick<TrashFlow, 'list' | 'restoreSteps' | 'archiveSteps' | 'deleteArchived' | 'emptyArchive'>

export type SessionArchive = {
  archive(sessionId: string, worktree?: WorktreeChoice): Promise<ArchiveHere>
  purgeSession(sessionId: string): Promise<void>
  archived(): ReturnType<SessionTrash['listTrash']>
  star(sessionId: string, on: boolean): void
  asking(askHost: ChangeAsker['askHost'], rpc: WindowRpc): ArchiveCommands
  readonly trash: Pick<
    SessionTrash,
    | 'archiveBusy'
    | 'archiveIfAtRest'
    | 'archiveLosses'
    | 'deleteWorktree'
    | 'deletingConversation'
    | 'keptByStar'
    | 'purgeSubagentSteps'
    | 'purgeTrashedRuns'
    | 'readTrashed'
    | 'readTrashedRun'
    | 'restoreSubagentSteps'
    | 'subagentTrashed'
    | 'subagentUsage'
    | 'trashSession'
    | 'trashSubagentSteps'
    | 'trashWithProject'
    | 'trashing'
  >
  readonly trashFlow: ArchiveCommands
  readonly housekeepingFlow: HousekeepingFlow
}

export type ArchiveDeps = {
  readonly modules: () => SessionsModules
  readonly host: SessionTrashHost & TrashFlowHost & StarHost & HousekeepingFlowHost
  readonly own: () => SessionTrashOwn & TrashFlowOwn
  readonly housekeepingTexts: HousekeepingTexts
}
