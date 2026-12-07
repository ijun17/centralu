import { declare, ack, type Declaration } from '../../rpc/declare.js'
import type { SessionArchive } from './port.js'
import { session, MERGE, fields, messages } from '../../links/routes.js'

/** The RPC methods of sessions/archive (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

/*
 * The session archive (#204; "trash" until #1404, kept in the method names because the protocol only grows).
 * These are the person's: these handlers are reached over the UI's socket and, for the central
 * Assistant's trash commands (#1219, `trash-flow.ts`), through the router; its deletes for good wait for the
 * person's card. The other agents' tools (`centralu-tools.ts`) and the apps' broker (`broker.ts`, `host_data`)
 * have no verb for any of it. Reading runs for the limited credential; deleting for good asks.
 */

/** What the handlers reach of the host: the archive, and the settling of deleted projects (`RpcServices`) */
type ArchiveContext = { mgr: { readonly archive: Pick<SessionArchive, 'trash' | 'purgeSession' | 'archived' | 'star'> }; settleDeletedProjects?: () => Promise<void> }

export const DECLARATIONS: readonly Declaration<ArchiveContext>[] = [
  declare('agents.archiveIfAtRest', {
    /** Moves the session to the archive when that loses nothing, and says so otherwise (#1512): the card names the move */
    rights: 'asks',
    route: session(),
    // The window's archive of a session that looks idle: only when nothing is lost (#1512)
    handler: async ({ sessionId, deleteExternal }, { mgr }) => {
      return mgr.archive.trash.archiveIfAtRest(sessionId, deleteExternal)
    },
  }),
  declare('agents.archiveLosses', {
    /**
     * Reads what an archive would lose (#1595): nothing moves; it names unanswered mail, which only the window reads
     * (mail.read), so the window's class
     */
    rights: 'window',
    route: session(),
    // What the window's archive dialog lists before it moves anything (#1595)
    handler: async ({ sessionId }, { mgr }) => {
      return { asks: mgr.archive.trash.archiveLosses(sessionId) }
    },
  }),
  declare('messages.subagentTrashed', {
    rights: 'everyday',
    route: session(),
    handler: async ({ sessionId, parentCallId }, { mgr }) => {
      return mgr.archive.trash.subagentTrashed(sessionId, parentCallId)
    },
  }),
  declare('sessions.setStarred', {
    // Archiving and deleting ask on their own; a star only orders the list and keeps the archive refusing
    rights: 'everyday',
    route: session(),
    handler: async ({ sessionId, starred }, { mgr }) => ack(mgr.archive.star(sessionId, starred)),
  }),
  declare('trash.list', {
    rights: 'everyday',
    route: MERGE,
    raw: true,
    handler: async (_p: unknown, { mgr }) => mgr.archive.archived(),
  }),
  declare('trash.readRun', {
    rights: 'everyday',
    // The records of deleted app-agent sessions (#378), on the machine whose app ran (`trash.list` names it)
    route: { kind: 'machine', result: fields({ messages }) },
    // The records of deleted app-agent sessions (#378), the person's like the rest of the trash
    handler: async ({ runId, limit, beforeSeq }, { mgr }) => {
      return mgr.archive.trash.readTrashedRun(runId, limit, beforeSeq)
    },
  }),
  declare('trash.purgeRuns', {
    rights: 'asks',
    route: { kind: 'machine' },
    handler: async (p, { mgr }) => mgr.archive.trash.purgeTrashedRuns(p.runIds),
  }),
  declare('trash.read', {
    rights: 'everyday',
    route: session(messages),
    handler: async ({ sessionId, limit, beforeSeq }, { mgr }) => {
      return mgr.archive.trash.readTrashed(sessionId, limit, beforeSeq)
    },
  }),
  declare('trash.purge', {
    rights: 'asks',
    route: session(),
    handler: async (p, { mgr, settleDeletedProjects }) => {
      await mgr.archive.purgeSession(p.sessionId)
      void settleDeletedProjects?.()
      return { ok: true as const }
    },
  }),
  declare('subagents.usage', {
    rights: 'everyday',
    route: MERGE,
    raw: true,
    // A session's subagent steps, to the trash without it and back (#418): the person's too, like the rest of the trash
    handler: async (_p: unknown, { mgr }) => mgr.archive.trash.subagentUsage(),
  }),
  declare('subagents.trash', {
    rights: 'everyday',
    route: session(),
    handler: async (p, { mgr }) => mgr.archive.trash.trashSubagentSteps(p.sessionId),
  }),
  declare('trash.restoreSubagentSteps', {
    rights: 'everyday',
    route: session(),
    handler: async (p, { mgr }) => ack(await mgr.archive.trash.restoreSubagentSteps(p.sessionId)),
  }),
  declare('trash.purgeSubagentSteps', {
    rights: 'asks',
    route: session(),
    handler: async ({ sessionId, upTo }, { mgr }) => ack(await mgr.archive.trash.purgeSubagentSteps(sessionId, upTo)),
  }),
  declare('trash.empty', {
    rights: 'asks',
    route: MERGE,
    raw: true,
    handler: async (_p: unknown, { mgr, settleDeletedProjects }) => {
      const r = await mgr.archive.trash.emptyTrash()
      void settleDeletedProjects?.()
      return r
    },
  }),
]
