import { z } from 'zod'
import { MachineId } from './machines.js'
import { HIDDEN_CHARS } from './plain-line.js'
import { AppId } from './entities/ids.js'
import { LinkedAppCallResult, LinkedAppsResult, LinkedApproveResult } from './linked-apps.js'

export const HubOffer = z.object({
  hub: z.object({ id: MachineId, name: z.string().min(1).max(200), label: MachineId.optional() }),
  mail: z.boolean().optional(),
  you: MachineId.optional(),
  apps: z.boolean().optional(),
  mailKinds: z.boolean().optional(),
})
export type HubOffer = z.infer<typeof HubOffer>
export const MailLater = z.object({ until: z.number(), clock: z.string().regex(/^\d\d:\d\d$/) })
export type MailLater = z.infer<typeof MailLater>

export const HubMailParams = z.object({
  sessionId: z.string().min(1).max(200),
  text: z.string().min(1).max(200_000),
  needsReply: z.boolean().optional(),
  urgent: z.boolean().optional(),
  to: z.string().min(1).max(300).optional(),
  replyTo: z.string().min(1).max(200).optional(),
  ends: z.boolean().optional(),
  name: z.string().max(500).optional(),
  notice: z.boolean().optional(),
  id: z.string().min(1).max(200).optional(),
  subject: z.string().max(500).optional(),
  choices: z.array(z.string().max(500)).max(10).optional(),
  choice: z.number().int().min(0).max(10).optional(),
  later: MailLater.optional(),
})
export type HubMailParams = z.infer<typeof HubMailParams>
export const HubMailResult = z.union([
  z.object({ ok: z.literal(true), messageId: z.string().min(1).max(200), to: z.string().max(500), address: z.string().max(300), ended: z.boolean().optional() }),
  z.object({ ok: z.literal(false), why: z.string().min(1).max(100), text: z.string().max(4000) }),
])
export type HubMailResult = z.infer<typeof HubMailResult>
export const HostMailParams = z.object({
  from: z.string().min(1).max(300),
  name: z.string().max(500).optional(),
  to: z.string().min(1).max(200),
  text: z.string().min(1).max(200_000),
  needsReply: z.boolean().optional(),
  urgent: z.boolean().optional(),
  replyTo: z.string().min(1).max(200).optional(),
  ends: z.boolean().optional(),
  notice: z.boolean().optional(),
  id: z.string().min(1).max(200).optional(),
  choices: z.array(z.string().max(500)).max(10).optional(),
  choice: z.number().int().min(0).max(10).optional(),
  later: MailLater.optional(),
})
export type HostMailParams = z.infer<typeof HostMailParams>
export const MailMoveParams = z.object({ from: z.string().min(1).max(300), to: z.string().min(1).max(300), ids: z.array(z.string().min(1).max(200)).min(1).max(500) })
export type MailMoveParams = z.infer<typeof MailMoveParams>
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
  sender: z.string().max(300).optional(),
})
export type MailRowState = z.infer<typeof MailRowState>
export const MailRowsParams = z.object({ rows: z.array(MailRowState).max(500) })
export const DirectoryEntry = z.object({
  address: z.string().min(1).max(300),
  name: z.string().max(500),
  project: z.string().max(500).nullable(),
  machine: z.string().max(200).nullable(),
  role: z.string().max(40),
  state: z.string().max(40),
  busy: z.boolean(),
  at: z.number(),
})
export type DirectoryEntry = z.infer<typeof DirectoryEntry>

export const LinkedAppsParams = z.object({
  session: z.string().min(1).max(200),
  start: z.object({ projectId: z.string().min(1).max(200), appId: AppId }).optional(),
})
export type LinkedAppsParams = z.infer<typeof LinkedAppsParams>
export const LinkedAppCallParams = z.object({
  call: z.string().min(1).max(200),
  session: z.string().min(1).max(200),
  projectId: z.string().min(1).max(200),
  appId: AppId,
  tool: z.string().min(1).max(200),
  args: z.record(z.string(), z.unknown()),
  waitMs: z.number().int().min(1_000).max(600_000),
  notListed: z.literal(true).optional(),
})
export type LinkedAppCallParams = z.infer<typeof LinkedAppCallParams>
export const LinkedAppCancelParams = z.object({ call: z.string().min(1).max(200) })
export type LinkedAppCancelParams = z.infer<typeof LinkedAppCancelParams>
export const LinkedAppNoticeParams = z.object({
  session: z.string().min(1).max(200),
  projectId: z.string().min(1).max(200),
  appId: AppId,
  name: z.string().max(500),
  text: z.string().min(1).max(8_000),
})
export type LinkedAppNoticeParams = z.infer<typeof LinkedAppNoticeParams>
export const LinkedApproveParams = z.object({
  session: z.string().min(1).max(200),
  app: z.string().min(1).max(300).refine((v) => !HIDDEN_CHARS.test(v)),
  tool: z.string().min(1).max(200).refine((v) => !HIDDEN_CHARS.test(v)),
  args: z.record(z.string(), z.unknown()),
  unasked: z.boolean(),
  waitMs: z.number().int().min(1_000).max(600_000),
})
export type LinkedApproveParams = z.infer<typeof LinkedApproveParams>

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
