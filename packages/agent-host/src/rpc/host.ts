import { declare, ack, type Declaration } from './declare.js'
import type { RpcServices } from './whole-host.js'
import { HUB } from '../links/routes.js'
import { RpcMethods } from '@cc/protocol'
import { rpcError } from '../kernel/rpc-error.js'

type HostContext = Pick<RpcServices, 'activity' | 'serveCredentials' | 'stopHost' | 'stopGate' | 'handover' | 'systemEnding' | 'devTabs'>

export const DECLARATIONS: readonly Declaration<HostContext>[] = [
  declare('host.activity', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { activity }) => {
      if (!activity) throw rpcError('This host does not report its activity')
      return activity()
    },
  }),
  declare('host.credentials', {
    rights: 'link',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { serveCredentials }) => serveCredentials?.(RpcMethods['host.credentials'].params.parse(p ?? {}).nonce) ?? { credentials: null },
  }),
  declare('host.stop', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { stopHost, stopGate }) => {
      if (!stopHost) {
        throw rpcError('This host runs under a Centralu window, which stops it: quit Centralu instead')
      }
      const { ifIdle, forUpdate } = RpcMethods['host.stop'].params.parse(p ?? {})
      if (ifIdle) {
        if (!stopGate) throw rpcError('This host cannot tell whether it is idle')
        const running = stopGate.busy()
        if (running) return { ok: false as const, ...running }
        stopGate.refuse()
      }
      setTimeout(() => stopHost({ forUpdate: forUpdate === true }), 50)
      return { ok: true as const }
    },
  }),
  declare('host.handover', {
    rights: 'everyday',
    route: HUB,
    handler: async ({ handover: h }, { handover }) => ack(handover?.(h)),
  }),
  declare('host.systemEnding', {
    rights: 'window',
    route: HUB,
    handler: async ({ cancelled }, { systemEnding }) => ack(systemEnding?.(cancelled === true)),
  }),
  declare('host.devTabCode', {
    rights: 'everyday',
    route: HUB,
    handler: async (_p, { devTabs }, ctx) => {
      if (!devTabs) throw rpcError('Only a desktop host trusts a dev browser tab')
      if (ctx?.rights !== 'limited' || ctx.session !== undefined) throw rpcError('Only a dev browser tab holding the limited credential asks to be trusted')
      return { code: devTabs.issueCode(ctx.client) }
    },
  }),
  declare('host.trustDevTab', {
    rights: 'asks',
    route: HUB,
    raw: true,
    handler: async () => {
      throw rpcError('Only a dev browser tab holding the limited credential asks to be trusted')
    },
  }),
  declare('host.devTabs', {
    rights: 'window',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { devTabs }) => devTabs?.list() ?? [],
  }),
  declare('host.revokeDevTab', {
    rights: 'window',
    route: HUB,
    handler: async ({ id }, { devTabs }) => {
      devTabs?.revoke(id)
      return { ok: true as const }
    },
  }),
]
