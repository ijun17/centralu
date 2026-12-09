import type { z } from 'zod'
import type { RpcMethodName, RpcMethods } from '@cc/protocol'
import type { CallContext } from '../transport/server.js'
import type { Rights } from '../transport/method-rights.js'
import type { Route } from '../links/routes.js'

type Params<M extends RpcMethodName> = z.output<(typeof RpcMethods)[M]['params']>
type Handler<P, C> = (params: P, ctx: C, call?: CallContext) => Promise<unknown>

/** One RPC method of the host: what the limited credential may do with it, how it reaches a linked machine, and what runs it */
export type Declaration<C> = {
  readonly method: RpcMethodName
  readonly rights: Rights
  readonly route: Route
  /** The parameters reach the handler as sent (`declare`) */
  readonly raw: boolean
  readonly handler: Handler<never, C>
}

/**
 * Declares `method` by its wire name; the dispatcher (rpc.ts) parses its parameters once before the handler runs. `raw` hands
 * them over as sent: to a handler that takes none, or one that checks something first (`host.stop` that it can stop, the rest
 * that their optional service is there), so a host without it answers that, not a validation error
 */
export function declare<M extends RpcMethodName, C>(method: M, d: { rights: Rights; route: Route; handler: Handler<Params<M>, C> }): Declaration<C>
export function declare<M extends RpcMethodName, C>(method: M, d: { rights: Rights; route: Route; raw: true; handler: Handler<unknown, C> }): Declaration<C>
export function declare<C>(method: RpcMethodName, d: { rights: Rights; route: Route; raw?: true; handler: Handler<never, C> }): Declaration<C> {
  return { method, rights: d.rights, route: d.route, raw: d.raw === true, handler: d.handler }
}

/** The answer of a method that only does something: `ack(work)` runs the work as an argument and answers `{ ok: true }` */
export const ack = (_done?: unknown) => ({ ok: true as const })
