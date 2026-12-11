import { DECLARATIONS as archive } from './archive/index.js'
import { DECLARATIONS as assistant } from './assistant/index.js'
import { DECLARATIONS as cards } from './cards/index.js'
import { DECLARATIONS as context } from './context/index.js'
import { DECLARATIONS as handoff } from './handoff/index.js'
import { DECLARATIONS as remote } from './remote/index.js'
import { DECLARATIONS as worktree } from './worktree/index.js'
import { declare, ack, type Declaration } from '../rpc/declare.js'
import type { RpcServices } from '../rpc/whole-host.js'
import { changesNotBelow, createAbove, settingsAbove } from '../transport/method-rights.js'
import { session, project, MERGE, sessionInfo, sessionResult, messages, type ScriptTextCall } from '../links/routes.js'
import { isObj } from '../kernel/json-value.js'
import { RpcMethods } from '@cc/protocol'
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
/** What the sessions' handlers are given: each member they call, typed by its owner; the hubs' offers; the sleeper */
type SessionsContext = Pick<RpcServices, 'hubs' | 'sleeper'> & {
  readonly archive: Pick<SessionArchive, 'trash'>
  readonly externals: Pick<ExternalConversations, 'listExternalSessions'>
  readonly inputs: Pick<TurnInputs, 'interrupt' | 'send'>
  readonly layout: Pick<SessionLayout, 'reorderSessions'>
  readonly remote: { readonly linkedHost: Pick<SessionRemote['linkedHost'], 'directedFromHub'> }
  readonly mail: { readonly view: Pick<MailSessionsView, 'stoppedBy'> }
  readonly processes: Pick<SessionProcesses, 'restartSession' | 'resumeSession' | 'switchTool'>
  readonly record: Pick<SessionRecord, 'loadMessages' | 'loadSubagentMessages' | 'messageFile' | 'messageImage' | 'saveAttachment' | 'searchMessages'>
  readonly sessionSettings: Pick<SessionSettings, 'clearBackgroundTasks' | 'clearError' | 'markRead' | 'rename' | 'stopBackgroundTask' | 'updateSettings'>
  readonly starts: Pick<SessionStarts, 'createSession'>
  readonly table: Pick<SessionTable, 'listSessions' | 'sessionOf'>
  readonly turnContinue: Pick<TurnContinue, 'stopContinue'>
}

/** The RPC methods of sessions (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

const NO_SLEEPER = 'Putting sessions to sleep is unavailable on this host'

/**
 * Who wrote a call's text when a script (the limited credential) made it (§8.1, #1468): its label, from the connection and
 * never from a field of the call. `_call` is for the compiler only: it must be a name in `SCRIPT_TEXT` (links/routes.ts), the list a
 * hub refuses to forward, so a new caller has to add its call there. Nothing checks that the name is the caller's own, or that a listed name has a caller
 */
const scriptAuthor = (_call: ScriptTextCall, ctx?: CallContext) => (ctx?.rights === 'limited' && !ctx.trustedDev ? { credential: scriptLabel(ctx.label) } : undefined)

const OWN: readonly Declaration<SessionsContext>[] = [
  declare('agents.createSession', {
    rights: { asks: createAbove, when: "it names a preset other than `ask`, or it carries a hub's preset (`fromHub`)" },
    route: project(sessionInfo, (p, q) => {
      const handoff = p.handoff
      if (!isObj(handoff) || typeof handoff.fromSessionId !== 'string') return p
      // The predecessor's note file lives on its own machine; one elsewhere is passed as text alone
      const { fromSessionId, ...rest } = handoff
      return { ...p, handoff: q.owns(fromSessionId) ? { ...rest, fromSessionId: q.strip(fromSessionId, 'The predecessor') } : rest }
    }),
    // A script (the limited credential) that starts a session with a first message owes nobody a wait: the work is the person's, a task answered in their Inbox (docs/plans/mailbox.md §10.6.3)
    handler: async (p, { hubs, starts }, ctx) => {
      // Where a worktree forked from (#1488): in the answer, as a linked computer's hub has no other way to read it
      let worktreeBase: string | undefined
      // A hub's start_agent (#2067): which hub, from the connection it came in on, never from the call
      const startedByHub = p.fromHub && ctx ? hubs?.on?.(ctx.client) : undefined
      const info = await starts.createSession({
        ...p,
        onWorktreeBase: (note) => (worktreeBase = note),
        fromScript: scriptAuthor('agents.createSession', ctx),
        ...(startedByHub ? { startedByHub } : {}),
        // The person's own window (#2350): the only start whose tool becomes the project's default
        ...(ctx?.window ? { personsPick: true as const } : {}),
      })
      // Created before that hub's offer arrived on this connection: recorded when it does
      if (p.fromHub && ctx && !startedByHub) hubs?.awaitOffer?.(ctx.client, info.id)
      return worktreeBase ? { ...info, worktreeBase } : info
    },
  }),
  declare('agents.send', {
    rights: 'everyday',
    route: session(),
    handler: async ({ sessionId, text, attachments }, { inputs }, ctx) => {
      // A script (the limited credential) is not the person typing: its text is stored and handed on as the script's, under the label of its connection (§8.1)
      await inputs.send(sessionId, text, attachments, undefined, true, scriptAuthor('agents.send', ctx))
      return { ok: true as const }
    },
  }),
  declare('agents.interrupt', {
    rights: 'everyday',
    route: session(),
    // `by`: a session on a hub stopped it (`LinkedSessions.interrupt`), which its stop notice names (W19)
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
    /** Moving to the trash drops owed reports, grants and waiting cards (owner, #1371) */
    rights: 'asks',
    route: session(),
    // Deleting moves the session to the trash (#204); only the trash.* methods (sessions/archive/rpc.ts) remove anything for good
    handler: async ({ sessionId, deleteWorktree, deleteExternal }, { archive }) => {
      return ack(await archive.trash.trashSession(sessionId, deleteWorktree, deleteExternal))
    },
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
    rights: {
      own: { refuses: changesNotBelow(['tool']), when: 'it switches the tool of its own session or one not below it: only a session above it does' },
    },
    route: session(sessionInfo),
    handler: async ({ sessionId, tool }, { processes }) => {
      return processes.switchTool(sessionId, tool)
    },
  }),
  declare('agents.updateSettings', {
    rights: {
      asks: settingsAbove,
      when: 'it sets a preset other than `ask`, or names a hand (`by`, `bySession`), which only a hub sends',
      own: { refuses: changesNotBelow(['model', 'effort', 'serviceTier']), when: 'it sets the model, effort or service tier of its own session or one not below it: only a session above it changes those' },
    },
    route: session(sessionInfo),
    handler: async (p, { remote, sessionSettings }) => {
      /*
       * **Fields are never pulled out one at a time.**
       *
       * When effort was added, pulling it out here was overlooked, and the UI sent it but it never
       * reached the host — nothing happened, silently, with no error. Passing the parsed result
       * through whole means this spot never needs fixing again as more settings are added.
       */
      const { sessionId, by, bySession, ...settings } = p
      // `by` comes only from a hub's Assistant or a session there, which direct no Assistant here (#1941)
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
    // Read on the machine the session runs on; the path it resolved is that machine's, so there is nothing to reveal here
    route: session((r) => {
      if (!isObj(r) || !('file' in r)) return r
      const { file: _file, ...rest } = r
      return rest
    }),
    handler: async ({ sessionId, path }, { record }) => {
      return record.messageImage(sessionId, path)
    },
  }),
  declare('messages.resolveFile', {
    rights: 'everyday',
    // A file on a linked machine cannot be revealed in this computer's file manager — refuse locally without forwarding
    route: {
      kind: 'noRemote',
      key: 'sessionId',
      refuse: () => ({
        ok: false,
        reason: 'not_found',
        message: 'This file is on another machine and cannot be revealed here',
      }),
    },
    handler: async ({ sessionId, path }, { record }) => {
      return record.messageFile(sessionId, path)
    },
  }),
  declare('messages.search', {
    rights: 'everyday',
    route: MERGE,
    handler: async ({ query, limit }, { record }) => {
      return record.searchMessages(query, limit)
    },
  }),
  declare('messages.load', {
    rights: 'everyday',
    route: session(messages),
    handler: async ({ sessionId, limit, beforeSeq }, { record }) => {
      return record.loadMessages(sessionId, limit, beforeSeq)
    },
  }),
  declare('messages.subagent', {
    rights: 'everyday',
    route: session(messages),
    handler: async ({ sessionId, parentCallId, afterSeq, limit }, { record }) => {
      return record.loadSubagentMessages(sessionId, parentCallId, afterSeq, limit)
    },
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
    handler: async (_p: unknown, { table }) => table.listSessions(),
  }),
  declare('sessions.rename', {
    rights: 'everyday',
    route: session(),
    handler: async ({ sessionId, name }, { sessionSettings }) => ack(sessionSettings.rename(sessionId, name)),
  }),
  declare('sessions.markRead', {
    rights: 'everyday',
    route: session(),
    handler: async ({ sessionId, seq }, { sessionSettings }) => ack(sessionSettings.markRead(sessionId, seq)),
  }),
  declare('sessions.clearError', {
    // Hiding a failure is the person's (an agent's script may not clear what went wrong with it)
    rights: 'window',
    route: session(),
    handler: async ({ sessionId, seq }, { sessionSettings }) => {
      return { ok: true as const, ...sessionSettings.clearError(sessionId, seq) }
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
    handler: async ({ sessionId, name, mime, dataBase64 }, { record }) => {
      return record.saveAttachment(sessionId, name, mime, dataBase64)
    },
  }),
]

/** The session core's methods and its sub-modules', which reach the window through the core's door (docs/architecture.md §2) */
type Each = typeof OWN | typeof cards | typeof archive | typeof handoff | typeof context | typeof worktree | typeof assistant | typeof remote
export const DECLARATIONS: readonly Each[number][] = [...OWN, ...cards, ...archive, ...handoff, ...context, ...worktree, ...assistant, ...remote]
