import { declare, ack, type Declaration } from '../../rpc/declare.js'
import type { SessionArchive } from './port.js'
import { session, MERGE, fields, messages } from '../../links/routes.js'

type ArchiveContext = { readonly archive: Pick<SessionArchive, 'trash' | 'purgeSession' | 'archived' | 'star'>; settleDeletedProjects?: () => Promise<void> }

export const DECLARATIONS: readonly Declaration<ArchiveContext>[] = [
  declare('agents.archiveIfAtRest', {
    rights: 'asks',
    route: session(),
    handler: async ({ sessionId, deleteExternal }, { archive }) => {
      return archive.trash.archiveIfAtRest(sessionId, deleteExternal)
    },
  }),
  declare('agents.archiveLosses', {
    rights: 'window',
    route: session(),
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
    route: { kind: 'machine', result: fields({ messages }) },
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
