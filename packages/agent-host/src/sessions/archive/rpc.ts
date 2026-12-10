import { declare, ack, type Declaration } from '../../rpc/declare.js'
import type { SessionArchive } from './port.js'
import { session, MERGE, fields, messages } from '../../links/routes.js'

/** The RPC methods of sessions/archive (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

/*
 * The session archive (#204; "trash" until #1404, kept in the method names because the protocol only grows).
 * These are the person's: these handlers are reached over the UI's socket and, for the central
 * Assistant's trash commands (#1219, `trash-flow.ts`), through the router; its deletes for good wait for the
 * person's card. The other agents' tools (the role table, `tools/roles.ts`) and the apps' broker (`broker.ts`, `host_data`)
 * have no verb for any of it. Reading runs for the limited credential; deleting for good asks.
 */

/** What the handlers reach of the host: the archive, and the settling of deleted projects (`RpcServices`) */
type ArchiveContext = { readonly archive: Pick<SessionArchive, 'trash' | 'purgeSession' | 'archived' | 'star'>; settleDeletedProjects?: () => Promise<void> }

export const DECLARATIONS: readonly Declaration<ArchiveContext>[] = [
  declare('agents.archiveIfAtRest', {
    /** Moves the session to the archive when that loses nothing, and says so otherwise (#1512): the card names the move */
    rights: 'asks',
    route: session(),
    // The window's archive of a session that looks idle: only when nothing is lost (#1512)
    handler: async ({ sessionId, deleteExternal }, { archive }) => {
      return archive.trash.archiveIfAtRest(sessionId, deleteExternal)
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
    handler: async ({ sessionId }, { archive }) => {
      return { asks: archive.trash.archiveLosses(sessionId) }
    },
  }),
  declare('messages.subagentTrashed', {
    rights: 'everyday',
    route: session(),
    handler: async ({ sessionId, parentCallId }, { archive }) => {
      return archive.trash.subagentTrashed(sessionId, parentCallId)
    },
  }),
  declare('sessions.setStarred', {
    // Archiving and deleting ask on their own; a star only orders the list and keeps the archive refusing
    rights: 'everyday',
    route: session(),
    handler: async ({ sessionId, starred }, { archive }) => ack(archive.star(sessionId, starred)),
  }),
  declare('trash.list', {
    rights: 'everyday',
    route: MERGE,
    raw: true,
    handler: async (_p: unknown, { archive }) => archive.archived(),
  }),
  declare('trash.readRun', {
    rights: 'everyday',
    // The records of deleted app-agent sessions (#378), on the machine whose app ran (`trash.list` names it)
    route: { kind: 'machine', result: fields({ messages }) },
    // The records of deleted app-agent sessions (#378), the person's like the rest of the trash
    handler: async ({ runId, limit, beforeSeq }, { archive }) => {
      return archive.trash.readTrashedRun(runId, limit, beforeSeq)
    },
  }),
  declare('trash.purgeRuns', {
    rights: 'asks',
    route: { kind: 'machine' },
    handler: async (p, { archive }) => archive.trash.purgeTrashedRuns(p.runIds),
  }),
  declare('trash.read', {
    rights: 'everyday',
    route: session(messages),
    handler: async ({ sessionId, limit, beforeSeq }, { archive }) => {
      return archive.trash.readTrashed(sessionId, limit, beforeSeq)
    },
  }),
  declare('trash.purge', {
    rights: 'asks',
    route: session(),
    handler: async (p, { settleDeletedProjects, archive }) => {
      await archive.purgeSession(p.sessionId)
      void settleDeletedProjects?.()
      return { ok: true as const }
    },
  }),
  declare('subagents.usage', {
    rights: 'everyday',
    route: MERGE,
    raw: true,
    // A session's subagent steps, to the trash without it and back (#418): the person's too, like the rest of the trash
    handler: async (_p: unknown, { archive }) => archive.trash.subagentUsage(),
  }),
  declare('subagents.trash', {
    rights: 'everyday',
    route: session(),
    handler: async (p, { archive }) => archive.trash.trashSubagentSteps(p.sessionId),
  }),
  declare('trash.restoreSubagentSteps', {
    rights: 'everyday',
    route: session(),
    handler: async (p, { archive }) => ack(await archive.trash.restoreSubagentSteps(p.sessionId)),
  }),
  declare('trash.purgeSubagentSteps', {
    rights: 'asks',
    route: session(),
    handler: async ({ sessionId, upTo }, { archive }) => ack(await archive.trash.purgeSubagentSteps(sessionId, upTo)),
  }),
  declare('trash.empty', {
    rights: 'asks',
    route: MERGE,
    raw: true,
    handler: async (_p: unknown, { settleDeletedProjects, archive }) => {
      const r = await archive.trash.emptyTrash()
      void settleDeletedProjects?.()
      return r
    },
  }),
]
