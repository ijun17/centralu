import { z } from 'zod'
import { OwnAgent, RelaunchCheck, SessionId } from '../../entities.js'
import { HostHandover } from '../../host-logon.js'
import { MachineId, RemoteShell } from '../../machines.js'
import { HostMailParams, HubOffer, LinkedAppCallParams, LinkedAppCancelParams, LinkedAppNoticeParams, LinkedAppsParams, LinkedApproveParams, MailMoveParams, MailRowsParams } from '../../machines-hub.js'

const StopWhen = z.enum(['idle', 'now'])

export const hostParams = {
  'updates.status': z.object({ force: z.boolean().default(false) }),
  'updates.setAuto': z.object({ enabled: z.boolean() }),
  'updates.setAutoApply': z.object({ enabled: z.boolean() }),
  'updates.apply': z.object({}),
  'updates.answerApply': z.object({
    requestId: z.string(),
    ready: z.boolean(),
    reason: z.string().optional(),
    version: z.string().optional(),
    relaunch: RelaunchCheck.nullable().optional(),
    windowVersion: z.string().optional(),
  }),
  'updates.reportApply': z.object({
    requestId: z.string(),
    ticket: z.string(),
    started: z.boolean().optional(),
    error: z.string().optional(),
  }),
  'ui.reportCrash': z.object({
    message: z.string().max(20_000),
    stack: z.string().max(20_000).default(''),
    componentStack: z.string().max(20_000).default(''),
    version: z.string().max(100).optional(),
  }),
  'ui.reportMemory': z.object({
    counts: z
      .record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9.]{0,39}$/), z.number().int().nonnegative().max(1e12))
      .refine((c) => Object.keys(c).length <= 80, 'at most 80 counts')
      .optional(),
  }),
  'requests.list': z.object({}),
  'requests.answer': z.object({ requestId: z.string().min(1).max(100), decision: z.enum(['allow', 'deny']) }),
  'programs.list': z.object({}),
  'programs.allow': z.object({ name: z.string().trim().min(1).max(200) }),
  'programs.revoke': z.object({ programId: z.string().regex(/^[0-9a-f]{8}$/) }),
  'ownAgents.list': z.object({}),
  'ownAgents.add': OwnAgent.omit({ id: true }),
  'ownAgents.change': OwnAgent,
  'ownAgents.remove': z.object({ agentId: OwnAgent.shape.id }),
  'ownAgents.check': z.object({ agentId: OwnAgent.shape.id }),
  'machines.list': z.object({}),
  'machines.add': z.object({
    name: z.string().min(1).max(64),
    sshTarget: z.string().min(1).max(255),
    shell: RemoteShell.default('posix'),
    wslDistro: z.string().max(64).nullable().optional(),
    command: z.string().max(1024).nullable().optional(),
    dataDir: z.string().max(255).nullable().optional(),
  }),
  'machines.sshHosts': z.object({}),
  'machines.probe': z.object({ sshTarget: z.string().min(1).max(255) }),
  'machines.remove': z.object({ machineId: MachineId }),
  'machines.reconnect': z.object({ machineId: MachineId }),
  'machines.disconnect': z.object({ machineId: MachineId }),
  'machines.revokeCredential': z.object({ machineId: MachineId, credentialId: z.string().regex(/^[0-9a-f]{8}$/) }),
  'machines.setAutoReconnect': z.object({ machineId: MachineId, autoReconnect: z.boolean() }),
  'machines.install': z.object({ machineId: MachineId }),
  'machines.update': z.object({ machineId: MachineId, when: StopWhen.optional() }),
  'machines.cancelUpdate': z.object({ machineId: MachineId }),
  'machines.rollback': z.object({ machineId: MachineId, when: StopWhen.optional() }),
  'machines.uninstall': z.object({ machineId: MachineId, when: StopWhen.optional() }),
  'machines.autostart': z.object({ machineId: MachineId, on: z.boolean().optional() }),
  'machines.activity': z.object({ machineId: MachineId }),
  'host.activity': z.object({}),
  'host.sessions': z.object({}),
  'host.readSession': z.object({
    sessionId: SessionId,
    limit: z.number().int().positive().optional(),
    around: z.number().int().optional(),
    toolLines: z.enum(['none', 'titles', 'full']).optional(),
    maxChars: z.number().int().min(2000).max(40_000).optional(),
    before: z.number().int().optional(),
    from: z.number().int().optional(),
  }),
  'host.recall': z.object({ query: z.string(), limit: z.number().int().positive().optional() }),
  'host.credentials': z.object({ nonce: z.string().min(8).max(64).optional() }),
  'host.stop': z.object({ ifIdle: z.boolean().optional(), forUpdate: z.boolean().optional() }),
  'host.handover': z.object({ handover: HostHandover.nullable() }),
  'host.systemEnding': z.object({ cancelled: z.boolean().optional() }),
  'host.devServer': z.object({ open: z.boolean().optional() }),
  'host.hubOffer': HubOffer,
  'host.mail': HostMailParams,
  'host.mailRows': MailRowsParams,
  'host.mailMove': MailMoveParams,
  'host.apps': LinkedAppsParams,
  'host.appCall': LinkedAppCallParams,
  'host.appCancel': LinkedAppCancelParams,
  'host.appNotice': LinkedAppNoticeParams,
  'host.approveAppCall': LinkedApproveParams,
} as const
