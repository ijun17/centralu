import { z } from 'zod'
import { NormalizedEvent } from './events.js'
import { withHandledEventName } from './miniapp-names.js'
import { ProtocolError } from './entities.js'
import { HostHandover, HostLogon } from './host-logon.js'
import { LINK_NONCE_BYTES, LINK_PUBLIC_KEY_BYTES, LINK_SIGNATURE_BYTES, base64urlShape } from './link-wire.js'

export { SHOWS_MINIAPP_NAMES, miniappEventName, miniappMethodName, handledMethodName } from './miniapp-names.js'

export const PROTOCOL_VERSION = 2

export const HostBuild = z.object({
  commit: z.string(),
  protocolVersion: z.number().int(),
  version: z.string().optional(),
  bundlePath: z.string().optional(),
  copyDir: z.string().optional(),
  oldest: z.string().regex(/^\d+\.\d+\.\d+[\w.+-]{0,64}$/).optional().catch(undefined),
})
export type HostBuild = z.infer<typeof HostBuild>

export const HelloServer = z.object({
  kind: z.literal('hello_ok'),
  protocolVersion: z.number(),
  resyncRequired: z.boolean().default(false),
  currentSeq: z.number().int().nonnegative(),
  streamEpoch: z.string().min(1).optional(),
  build: HostBuild.optional(),
  elevated: z.boolean().optional(),
  logon: HostLogon.optional().catch(undefined),
  handover: HostHandover.optional().catch(undefined),
  updateContinued: z.array(z.object({ sessionId: z.string(), at: z.number() })).optional().catch(undefined),
  rights: z.enum(['full', 'limited']).optional().catch(undefined),
  trustedDev: z.literal(true).optional().catch(undefined),
  miniappNames: z.literal(true).optional().catch(undefined),
  takesSecrets: z.literal(true).optional().catch(undefined),
  takesSignInKey: z.literal(true).optional().catch(undefined),
})
export type HelloServer = z.infer<typeof HelloServer>

export const RpcRequest = z.object({
  kind: z.literal('rpc'),
  id: z.string(),
  method: z.string(),
  params: z.unknown(),
})
export type RpcRequest = z.infer<typeof RpcRequest>

export const RpcResponse = z.union([
  z.object({ kind: z.literal('res'), id: z.string(), ok: z.literal(true), result: z.unknown() }),
  z.object({ kind: z.literal('res'), id: z.string(), ok: z.literal(false), error: ProtocolError }),
])
export type RpcResponse = z.infer<typeof RpcResponse>

export const EventPush = z.object({
  kind: z.literal('event'),
  seq: z.number(),
  event: NormalizedEvent,
})
export type EventPush = z.infer<typeof EventPush>

export const TerminalPush = z.object({
  kind: z.literal('term'),
  terminalId: z.string(),
  data: z.string(),
})
export type TerminalPush = z.infer<typeof TerminalPush>

export const TerminalExit = z.object({
  kind: z.literal('term_exit'),
  terminalId: z.string(),
  exitCode: z.number().nullable(),
})
export type TerminalExit = z.infer<typeof TerminalExit>

export const ProofServer = z.object({
  kind: z.literal('proof'),
  nonce: z.string(),
  mac: z.string(),
  hostNonce: z.string().regex(base64urlShape(LINK_NONCE_BYTES)).optional().catch(undefined),
  hostKey: z.string().regex(base64urlShape(LINK_PUBLIC_KEY_BYTES)).optional().catch(undefined),
  sig: z.string().regex(base64urlShape(LINK_SIGNATURE_BYTES)).optional().catch(undefined),
})
export type ProofServer = z.infer<typeof ProofServer>

export const CANCEL_CALL_METHOD = 'call.cancel'

export const ServerFrame = z.union([
  HelloServer,
  ProofServer,
  EventPush,
  RpcResponse,
  TerminalPush,
  TerminalExit,
  RpcRequest,
])
export type ServerFrame = z.infer<typeof ServerFrame>
export function parseServerFrame(raw: unknown) {
  return ServerFrame.safeParse(withHandledEventName(raw))
}
