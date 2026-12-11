import { z } from 'zod'
import { MachineId } from './machines.js'
import { HIDDEN_CHARS } from './plain-line.js'
import { AppId } from './entities/ids.js'
import { LinkedAppCallResult, LinkedAppsResult, LinkedApproveResult } from './linked-apps.js'

// The calls a machine makes to its hub (docs/protocol.md §1 "reverse direction"; docs/rpc/machines.md, docs/rpc/mail.md,
// docs/rpc/apps.md); only the host reads them, so the UI's bundle leaves them out (#1648).

/**
 * `host.hubOffer`. The machine calls the hub back on the connection the offer came in on and no other. Without `you`, a
 * machine's session mails only its `parent`. `label`: the prefix the hub's own sessions go under there, `<label>.<id>`; a
 * withdrawal (`LinkedMachineConnection.withdrawOffer`) sends none, and the machine makes one from `name`
 */
export const HubOffer = z.object({
  hub: z.object({ id: MachineId, name: z.string().min(1).max(200), label: MachineId.optional() }),
  mail: z.boolean().optional(),
  you: MachineId.optional(),
  apps: z.boolean().optional(),
  /** It sends and reads mail kinds (`ends`, `ended`; docs/plans/mail-kinds.md §5); absent: an older hub, whose mail is downgraded for it */
  mailKinds: z.boolean().optional(),
})
export type HubOffer = z.infer<typeof HubOffer>
/**
 * The hub qualifies `sessionId` with the machine the call came in on and finds the parent in its own record, never in
 * these parameters (docs/plans/linked-mail.md §3)
 */
export const HubMailParams = z.object({
  sessionId: z.string().min(1).max(200),
  // The hub checks the length as for its own sessions, and refuses it in its words
  text: z.string().min(1).max(200_000),
  needsReply: z.boolean().optional(),
  urgent: z.boolean().optional(),
  /** As the hub names it (`session:<hub id>/<id>`); none: the session that started the sender */
  to: z.string().min(1).max(300).optional(),
  replyTo: z.string().min(1).max(200).optional(),
  /** With `replyTo` (docs/plans/mail-kinds.md §5): true for an answer, false for an ask (`needsReply`) or a note said in reply;
   * absent: a reply as an older peer meant it, an answer to the mail it names only */
  ends: z.boolean().optional(),
  name: z.string().max(500).optional(),
  /** Written as the machine's notice, never the hub's, and only to a session that mailed one of the machine's sessions */
  notice: z.boolean().optional(),
  /** Picked by the sender; a second send of it is the one already kept, so a send whose answer was lost can be retried */
  id: z.string().min(1).max(200).optional(),
  /** With `to: 'person'` (#1987); an older hub refuses `person` as `bad_address` */
  subject: z.string().max(500).optional(),
  choices: z.array(z.string().max(500)).max(10).optional(),
  /** On an answer to an ask with choices (#2633): the number picked; 0 from an older peer is an answer in words */
  choice: z.number().int().min(0).max(10).optional(),
})
export type HubMailParams = z.infer<typeof HubMailParams>
/** A refusal writes nothing; `not_yours`: this hub did not start that session (another hub may have) */
export const HubMailResult = z.union([
  // `address`: the recipient as the hub names it, which the sender's copy is kept under. `ended`: whether an answer ended its ask on the
  // host that holds the reader's row (docs/plans/mail-kinds.md §5); absent from an older host, which ended it
  z.object({ ok: z.literal(true), messageId: z.string().min(1).max(200), to: z.string().max(500), address: z.string().max(300), ended: z.boolean().optional() }),
  z.object({ ok: z.literal(false), why: z.string().min(1).max(100), text: z.string().max(4000) }),
])
export type HubMailResult = z.infer<typeof HubMailResult>
/**
 * Taken only on a connection a hub offered on, and only from that hub's addresses (docs/plans/linked-mail.md §6).
 * `from: 'person'` is the hub's person answering from its Inbox; an older machine refuses it (`not_allowed`)
 */
export const HostMailParams = z.object({
  from: z.string().min(1).max(300),
  name: z.string().max(500).optional(),
  to: z.string().min(1).max(200),
  text: z.string().min(1).max(200_000),
  needsReply: z.boolean().optional(),
  urgent: z.boolean().optional(),
  replyTo: z.string().min(1).max(200).optional(),
  /** As `HubMailParams.ends` */
  ends: z.boolean().optional(),
  notice: z.boolean().optional(),
  /** As `HubMailParams.id` */
  id: z.string().min(1).max(200).optional(),
  /** As `HubMailParams.choices` and `.choice` (#2633) */
  choices: z.array(z.string().max(500)).max(10).optional(),
  choice: z.number().int().min(0).max(10).optional(),
})
export type HostMailParams = z.infer<typeof HostMailParams>
/** A hub's handoff moved `from`'s tasks here to `to`, and messages this machine's sessions sent `from` (#2530); the machine moves only those */
export const MailMoveParams = z.object({ from: z.string().min(1).max(300), to: z.string().min(1).max(300), ids: z.array(z.string().min(1).max(200)).min(1).max(500) })
export type MailMoveParams = z.infer<typeof MailMoveParams>
/** One recipient row of a message that crossed a link, as the sender knows it; the other side only merges it forward */
export const MailRowState = z.object({
  messageId: z.string().min(1).max(200),
  recipient: z.string().min(1).max(300),
  deliveredAt: z.number().nullable(),
  readAt: z.number().nullable(),
  settled: z.string().max(40).nullable(),
  settledAt: z.number().nullable(),
  answerId: z.string().max(200).nullable(),
  releasedAt: z.number().nullable(),
  releasedWhy: z.string().max(40).nullable(),
  /** As the hub names it: a hub passes a row of mail between two machines on by it */
  sender: z.string().max(300).optional(),
})
export type MailRowState = z.infer<typeof MailRowState>
export const MailRowsParams = z.object({ rows: z.array(MailRowState).max(500) })
/** One session a directory search found (docs/plans/linked-mail.md §8) */
export const DirectoryEntry = z.object({
  address: z.string().min(1).max(300),
  name: z.string().max(500),
  project: z.string().max(500).nullable(),
  machine: z.string().max(200).nullable(),
  role: z.string().max(40),
  state: z.string().max(40),
  busy: z.boolean(),
  /** When it last waited or started, ms */
  at: z.number(),
})
export type DirectoryEntry = z.infer<typeof DirectoryEntry>
// A project's app used across a link (docs/plans/remote-hub.md §13.3). `session` is the caller's id on its own host;
// the app's host qualifies it by the link the call came on, never by what the call says.

/** `start`: start that app first if it has not listed its tools yet, as attaching one here does */
export const LinkedAppsParams = z.object({
  session: z.string().min(1).max(200),
  start: z.object({ projectId: z.string().min(1).max(200), appId: AppId }).optional(),
})
export type LinkedAppsParams = z.infer<typeof LinkedAppsParams>
/** The same `call` again is waited on again, never a second run. Answered within `waitMs`, or `running` */
export const LinkedAppCallParams = z.object({
  call: z.string().min(1).max(200),
  session: z.string().min(1).max(200),
  projectId: z.string().min(1).max(200),
  appId: AppId,
  tool: z.string().min(1).max(200),
  args: z.record(z.string(), z.unknown()),
  waitMs: z.number().int().min(1_000).max(600_000),
  /** Not in the session's list when its agent called: refused there and recorded, never run */
  notListed: z.literal(true).optional(),
})
export type LinkedAppCallParams = z.infer<typeof LinkedAppCallParams>
/** A run already ended stays recorded */
export const LinkedAppCancelParams = z.object({ call: z.string().min(1).max(200) })
export type LinkedAppCancelParams = z.infer<typeof LinkedAppCancelParams>
/** `session` by the receiver's id, the app by the sender's project id */
export const LinkedAppNoticeParams = z.object({
  session: z.string().min(1).max(200),
  projectId: z.string().min(1).max(200),
  appId: AppId,
  name: z.string().max(500),
  text: z.string().min(1).max(8_000),
})
export type LinkedAppNoticeParams = z.infer<typeof LinkedAppNoticeParams>
/**
 * A hop of an app chain made for a session of the other host (#2633, owner 12-06): that host decides it as one of its own sessions' calls
 * (`SessionAppsHub.approveCall`), with its card in the session's slot. `unasked`: the tool runs unasked as the host running the app reads it
 */
export const LinkedApproveParams = z.object({
  session: z.string().min(1).max(200),
  // Shown on the person's card: no character that hides what it says or breaks the line (`HIDDEN_CHARS`)
  app: z.string().min(1).max(300).refine((v) => !HIDDEN_CHARS.test(v)),
  tool: z.string().min(1).max(200).refine((v) => !HIDDEN_CHARS.test(v)),
  args: z.record(z.string(), z.unknown()),
  unasked: z.boolean(),
  waitMs: z.number().int().min(1_000).max(600_000),
})
export type LinkedApproveParams = z.infer<typeof LinkedApproveParams>

/** Not RPC methods: the router never sees them, and a hub answers them only through its link's handler */
export const HubMethods = {
  'hub.mail': { params: HubMailParams, result: HubMailResult },
  'hub.mailRows': { params: MailRowsParams, result: z.object({ ok: z.literal(true) }) },
  'hub.apps': { params: LinkedAppsParams, result: LinkedAppsResult },
  'hub.appCall': { params: LinkedAppCallParams, result: LinkedAppCallResult },
  'hub.appCancel': { params: LinkedAppCancelParams, result: z.object({ ok: z.literal(true) }) },
  'hub.appNotice': { params: LinkedAppNoticeParams, result: z.object({ ok: z.literal(true) }) },
  'hub.approveAppCall': { params: LinkedApproveParams, result: LinkedApproveResult },
} as const
export type HubMethodName = keyof typeof HubMethods
