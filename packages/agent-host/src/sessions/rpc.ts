import { DECLARATIONS as archive } from './archive/index.js'
import { DECLARATIONS as assistant } from './assistant/index.js'
import { DECLARATIONS as cards } from './cards/index.js'
import { DECLARATIONS as context } from './context/index.js'
import { DECLARATIONS as handoff } from './handoff/index.js'
import { DECLARATIONS as remote } from './remote/index.js'
import { DECLARATIONS as worktree } from './worktree/index.js'
import { declare, ack, type Declaration } from '../rpc/declare.js'
import type { RpcServices } from '../rpc/whole-host.js'
import { createAbove, settingsAbove, SETTINGS_NOT_BELOW, SWITCH_TOOL_RIGHTS } from '../transport/method-rights.js'
import { session, project, MERGE, sessionInfo, sessionResult, messages, type ScriptTextCall } from '../links/routes.js'
import { isObj } from '../kernel/json-value.js'
import { readNumberOf, RpcMethods } from '@cc/protocol'
import { requireService } from '../kernel/rpc-error.js'
import { scriptLabel } from '../transport/script-label.js'
import type { CallContext } from '../transport/server.js'
import type { SessionArchive } from './archive/index.js'
import type { ExternalConversations } from './external-conversations.js'
import type { SessionTable } from './session-core.js'
import type { SessionLayout } from './session-layout.js'
import type { SessionProcesses } from './session-processes.js'
import type { SessionRecord } from './session-record.js'
import type { SessionSettings } from './session-settings.js'
import type { SessionStarts } from './session-start.js'
import type { TurnContinue } from './turn-continue.js'
import type { TurnInputs } from './turn-inputs.js'
import type { MailSessionsView } from '../mail/port.js'
import type { SessionRemote } from './remote/port.js'
type SessionsContext = Pick<RpcServices, 'hubs' | 'sleeper'> & {
  readonly archive: Pick<SessionArchive, 'trash'>
  readonly externals: Pick<ExternalConversations, 'listExternalSessions'>
  readonly inputs: Pick<TurnInputs, 'interrupt' | 'send' | 'sendsSettled' | 'sent'>
  readonly layout: Pick<SessionLayout, 'reorderSessions'>
  readonly remote: { readonly linkedHost: Pick<SessionRemote['linkedHost'], 'directedFromHub'> }
  readonly mail: { readonly view: Pick<MailSessionsView, 'stoppedBy'> }
  readonly processes: Pick<SessionProcesses, 'restartSession' | 'resumeSession' | 'switchTool'>
  readonly record: Pick<SessionRecord, 'loadMessages' | 'loadSubagentMessages' | 'mailRow' | 'messageFile' | 'messageImage' | 'saveAttachment' | 'saveSecret' | 'searchMessages'>
  readonly sessionSettings: Pick<SessionSettings, 'clearBackgroundTasks' | 'clearError' | 'markRead' | 'rename' | 'stopBackgroundTask' | 'updateSettings'>
  readonly starts: Pick<SessionStarts, 'createSession'>
  readonly table: Pick<SessionTable, 'listSessions' | 'sessionOf'>
  readonly turnContinue: Pick<TurnContinue, 'stopContinue'>
}

const NO_SLEEPER = 'Putting sessions to sleep is unavailable on this host'

const scriptAuthor = (_call: ScriptTextCall, ctx?: CallContext) => (ctx?.rights === 'limited' ? { credential: scriptLabel(ctx.label) } : undefined)

const OWN: readonly Declaration<SessionsContext>[] = [
  declare('agents.createSession', {
    rights: { asks: createAbove, when: "it names a preset other than `ask`, or it carries a hub's preset (`fromHub`)" },
    route: project(sessionInfo, (p, q) => {
      const handoff = p.handoff
      if (!isObj(handoff) || typeof handoff.fromSessionId !== 'string') return p
      const { fromSessionId, ...rest } = handoff
      return { ...p, handoff: q.owns(fromSessionId) ? { ...rest, fromSessionId: q.strip(fromSessionId, 'The predecessor') } : rest }
    }),
    handler: async (p, { hubs, starts }, ctx) => {
      let worktreeBase: string | undefined
      const startedByHub = p.fromHub && ctx ? hubs?.on?.(ctx.client) : undefined
      const info = await starts.createSession({
        ...p,
        onWorktreeBase: (note) => (worktreeBase = note),
        fromScript: scriptAuthor('agents.createSession', ctx),
        ...(startedByHub ? { startedByHub } : {}),
        ...(ctx?.window ? { personsPick: true as const } : {}),
      })
      if (p.fromHub && ctx && !startedByHub) hubs?.awaitOffer?.(ctx.client, info.id)
      return worktreeBase ? { ...info, worktreeBase } : info
    },
  }),
  declare('agents.send', {
    rights: 'everyday',
    route: session(),
    handler: async ({ sessionId, text, attachments, id, after }, { inputs }, ctx) => {
      await inputs.send(sessionId, text, attachments, { id, after, fromPerson: true, fromScript: scriptAuthor('agents.send', ctx) })
      return { ok: true as const }
    },
  }),
  declare('agents.sent', {
    rights: 'everyday',
    route: session(),
    handler: async ({ sessionId, id, after }, { inputs }) => ({ seq: await inputs.sent(sessionId, id, after) }),
  }),
  declare('agents.interrupt', {
    rights: 'everyday',
    route: session(),
    handler: async (p, { inputs, mail }) => {
      if (p.by) mail.view.stoppedBy(p.sessionId, p.by)
      return ack(inputs.interrupt(p.sessionId))
    },
  }),
  declare('agents.stopBackgroundTask', {
    rights: 'everyday',
    route: session(),
    handler: async ({ sessionId, taskId }, { sessionSettings }) => ack(await sessionSettings.stopBackgroundTask(sessionId, taskId)),
  }),
  declare('agents.clearBackgroundTasks', {
    rights: 'everyday',
    route: session(),
    handler: async (p, { sessionSettings }) => ack(sessionSettings.clearBackgroundTasks(p.sessionId)),
  }),
  declare('agents.deleteSession', {
    rights: 'asks',
    route: session(),
    handler: async ({ sessionId, deleteWorktree, deleteExternal }, { archive }) => ack(await archive.trash.trashSession(sessionId, deleteWorktree, deleteExternal)),
  }),
  declare('agents.restartSession', {
    rights: 'everyday',
    route: session(sessionResult),
    handler: async (p, { processes }) => processes.restartSession(p.sessionId),
  }),
  declare('agents.resumeSession', {
    rights: 'everyday',
    route: session(sessionResult),
    handler: async (p, { processes }) => processes.resumeSession(p.sessionId),
  }),
  declare('agents.switchTool', {
    rights: SWITCH_TOOL_RIGHTS,
    route: session(sessionInfo),
    handler: async ({ sessionId, tool }, { processes }) => processes.switchTool(sessionId, tool),
  }),
  declare('agents.updateSettings', {
    rights: {
      asks: settingsAbove,
      when: 'it sets a preset other than `ask`, or names a hand (`by`, `bySession`), which only a hub sends',
      own: SETTINGS_NOT_BELOW,
    },
    route: session(sessionInfo),
    handler: async (p, { remote, sessionSettings }) => {
      const { sessionId, by, bySession, ...settings } = p
      if (by || bySession) remote.linkedHost.directedFromHub(sessionId)
      return await sessionSettings.updateSettings(sessionId, settings, bySession ? { session: bySession } : by ? 'assistant' : 'person')
    },
  }),
  declare('agents.listExternalSessions', {
    rights: 'everyday',
    route: project((r, q) => q.externalSessions(r)),
    handler: async ({ projectId, tool, limit }, { externals }) => {
      return externals.listExternalSessions(projectId, tool, limit)
    },
  }),
  declare('agents.sleepPolicy', {
    rights: 'everyday',
    route: { kind: 'machine' },
    raw: true,
    handler: async (_p: unknown, { sleeper }) => requireService(sleeper, NO_SLEEPER).policy(),
  }),
  declare('agents.setSleepPolicy', {
    rights: 'everyday',
    route: { kind: 'machine' },
    raw: true,
    handler: async (p: unknown, { sleeper }) => requireService(sleeper, NO_SLEEPER).setAfterMinutes(RpcMethods['agents.setSleepPolicy'].params.parse(p).afterMinutes),
  }),
  declare('messages.image', {
    rights: 'everyday',
    route: session((r) => {
      if (!isObj(r) || !('file' in r)) return r
      const { file: _file, ...rest } = r
      return rest
    }),
    handler: async ({ sessionId, path }, { record }) => record.messageImage(sessionId, path),
  }),
  declare('messages.resolveFile', {
    rights: 'everyday',
    route: {
      kind: 'noRemote',
      key: 'sessionId',
      refuse: () => ({
        ok: false,
        reason: 'not_found',
        message: 'This file is on another machine and cannot be revealed here',
      }),
    },
    handler: async ({ sessionId, path }, { record }) => record.messageFile(sessionId, path),
  }),
  declare('messages.search', {
    rights: 'everyday',
    route: MERGE,
    handler: async ({ query, limit }, { record }) => record.searchMessages(query, limit),
  }),
  declare('messages.load', {
    rights: 'everyday',
    route: session(messages),
    handler: async (p, { inputs, record }) => {
      if (p.settled) await inputs.sendsSettled(p.sessionId)
      return record.loadMessages(p.sessionId, p.limit, p.beforeSeq, p.role)
    },
  }),
  declare('messages.mailRow', {
    rights: 'everyday',
    route: session(),
    handler: async (p, { record }) => record.mailRow(p.sessionId, p.mailId),
  }),
  declare('messages.subagent', {
    rights: 'everyday',
    route: session(messages),
    handler: async ({ sessionId, parentCallId, afterSeq, limit }, { record }) => record.loadSubagentMessages(sessionId, parentCallId, afterSeq, limit),
  }),
  declare('sessions.reorder', {
    rights: 'everyday',
    route: project(
      (r, q) => q.sessions(r),
      (p, q) => ({ ...p, orderedIds: Array.isArray(p.orderedIds) ? p.orderedIds.map((id) => q.strip(id, 'A session in the order')) : p.orderedIds }),
    ),
    handler: async ({ projectId, orderedIds }, { layout }) => {
      return layout.reorderSessions(projectId, orderedIds)
    },
  }),
  declare('sessions.list', {
    rights: 'everyday',
    route: MERGE,
    raw: true,
    handler: async (_p: unknown, { table }) => table.listSessions().map((s) => ({ ...s, lastReadSeq: readNumberOf(s) })),
  }),
  declare('sessions.rename', {
    rights: 'everyday',
    route: session(),
    handler: async ({ sessionId, name }, { sessionSettings }) => ack(sessionSettings.rename(sessionId, name)),
  }),
  declare('sessions.markRead', {
    rights: 'everyday',
    route: session(),
    handler: async ({ sessionId, ...mark }, { sessionSettings }) => ack(sessionSettings.markRead(sessionId, mark)),
  }),
  declare('sessions.clearError', {
    rights: 'window',
    route: session(),
    handler: async ({ sessionId, ...mark }, { sessionSettings }) => {
      return { ok: true as const, ...sessionSettings.clearError(sessionId, mark) }
    },
  }),
  declare('sessions.stopContinue', {
    rights: 'window',
    route: session(),
    handler: async ({ sessionId }, { table, turnContinue }) => {
      table.sessionOf(sessionId)
      return { ok: true as const, stopped: turnContinue.stopContinue(sessionId) }
    },
  }),
  declare('attachments.save', {
    rights: 'everyday',
    route: session(),
    handler: async ({ sessionId, name, mime, dataBase64 }, { record }) => record.saveAttachment(sessionId, name, mime, dataBase64),
  }),
  declare('secrets.save', {
    rights: 'window',
    route: session(),
    handler: async ({ sessionId, file, value }, { record }) => record.saveSecret(sessionId, file, value),
  }),
]

type Each = typeof OWN | typeof cards | typeof archive | typeof handoff | typeof context | typeof worktree | typeof assistant | typeof remote
export const DECLARATIONS: readonly Each[number][] = [...OWN, ...cards, ...archive, ...handoff, ...context, ...worktree, ...assistant, ...remote]
