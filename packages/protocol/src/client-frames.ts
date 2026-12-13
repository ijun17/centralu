import { z } from 'zod'
import { ProtocolError } from './entities.js'
import { RpcRequest } from './envelope.js'
import { LINK_SIGNATURE_BYTES, base64urlShape } from './link-wire.js'

export const HelloClient = z.object({
  kind: z.literal('hello'),
  token: z.string(),
  protocolVersion: z.number(),
  afterSeq: z.number().int().nonnegative().optional(),
  streamEpoch: z.string().min(1).max(200).optional(),
  shows: z.array(z.string().max(40)).max(16).optional().catch(undefined),
  devTabKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional().catch(undefined),
  client: z.string().max(200).optional().catch(undefined),
  auth: z
    .object({
      key: z.string().regex(/^[0-9a-f]{8}$/),
      sig: z.string().regex(base64urlShape(LINK_SIGNATURE_BYTES)),
    })
    .optional()
    .catch(undefined),
})
export type HelloClient = z.infer<typeof HelloClient>
export const ProveClient = z.object({
  kind: z.literal('prove'),
  nonce: z.string().regex(/^[A-Za-z0-9_-]{22,128}$/),
  credential: z.string().regex(/^[0-9a-f]{8}$/).optional().catch(undefined),
  key: z.string().regex(/^[0-9a-f]{8}$/).optional().catch(undefined),
})
export type ProveClient = z.infer<typeof ProveClient>
export const RpcAnswer = z.object({
  kind: z.literal('res'),
  id: z.string(),
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: ProtocolError.optional(),
})
export type RpcAnswer = z.infer<typeof RpcAnswer>
export const ClientFrame = z.discriminatedUnion('kind', [HelloClient, ProveClient, RpcRequest, RpcAnswer])
export type ClientFrame = z.infer<typeof ClientFrame>
export function parseClientFrame(raw: unknown) {
  return ClientFrame.safeParse(raw)
}
