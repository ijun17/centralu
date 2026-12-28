import type { z } from 'zod'
import type { RpcMethodName, RpcMethods } from '@cc/protocol'
import type { CallContext } from '../transport/server.js'
import type { Rights } from '../transport/method-rights.js'
import type { Route } from '../links/routes.js'

type Params<M extends RpcMethodName> = z.output<(typeof RpcMethods)[M]['params']>
type Handler<P, C> = (params: P, ctx: C, call?: CallContext) => Promise<unknown>

export type Declaration<C> = {
  readonly method: RpcMethodName
  readonly rights: Rights
  readonly route: Route
  readonly raw: boolean
  readonly handler: Handler<never, C>
}

export function declare<M extends RpcMethodName, C>(method: M, d: { rights: Rights; route: Route; handler: Handler<Params<M>, C> }): Declaration<C>
export function declare<M extends RpcMethodName, C>(method: M, d: { rights: Rights; route: Route; raw: true; handler: Handler<unknown, C> }): Declaration<C>
export function declare<C>(method: RpcMethodName, d: { rights: Rights; route: Route; raw?: true; handler: Handler<never, C> }): Declaration<C> {
  return { method, rights: d.rights, route: d.route, raw: d.raw === true, handler: d.handler }
}

export type HubsKnown = { on?(client: number): unknown }

export const personsWindow = (call: CallContext | undefined, hubs: HubsKnown | undefined): boolean => call !== undefined && (call.window === true || hubs?.on?.(call.client) !== undefined)

export const ack = (_done?: unknown) => ({ ok: true as const })
