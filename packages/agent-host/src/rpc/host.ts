import { declare, ack, type Declaration } from './declare.js'
import type { RpcServices } from './whole-host.js'
import { HUB } from '../links/routes.js'
import { RpcMethods } from '@cc/protocol'
import { rpcError } from '../kernel/rpc-error.js'

/**
 * The RPC methods of the host itself, its lifecycle and transport (docs/architecture.md §2): declared in the window layer, as a
 * base layer takes no module. What the limited credential may do with each, how it reaches a linked machine, and its handler
 */

/** What the handlers reach of the host: its lifecycle and transport services (`RpcServices`) */
type HostContext = Pick<RpcServices, 'activity' | 'serveCredentials' | 'stopHost' | 'stopGate' | 'handover' | 'systemEnding' | 'devTabs'>

export const DECLARATIONS: readonly Declaration<HostContext>[] = [
  declare('host.activity', {
    rights: 'everyday',
    // The hub's own answer; a hub asks a remote's through `machines.activity`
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
    /** What `kill` does anyway; `centralu serve --stop` asks for it */
    rights: 'everyday',
    // Stopping a remote host is `centralu serve --stop` over ssh, never a call through the link
    route: HUB,
    raw: true,
    handler: async (p: unknown, { stopHost, stopGate }) => {
      if (!stopHost) {
        throw rpcError('This host runs under the Centralu app, which stops it: quit the app instead')
      }
      const { ifIdle, forUpdate } = RpcMethods['host.stop'].params.parse(p ?? {})
      if (ifIdle) {
        if (!stopGate) throw rpcError('This host cannot tell whether it is idle')
        // No await from the check to the refusal: nothing can start in between (lifecycle/stop-gate.ts)
        const running = stopGate.busy()
        if (running) return { ok: false as const, ...running }
        stopGate.refuse()
      }
      // After this answer has been written: the shutdown closes the socket it travels on
      setTimeout(() => stopHost({ forUpdate: forUpdate === true }), 50)
      return { ok: true as const }
    },
  }),
  declare('host.handover', {
    /**
     * A sign-in's serve saying it waits to take over, or gave up (#1224): a note of a fixed shape (a state and a time, no
     * text) on the machine's row, which moves and stops nothing (#1711, docs/plans/key-pairing.md §4.4). Everyday, so the
     * launcher says it with the limited credential and no full one crosses a port for it; `host.stop` does far more
     */
    rights: 'everyday',
    // A sign-in's serve on this machine telling its own host about the hand-over (#1224); never through a link
    route: HUB,
    handler: async ({ handover: h }, { handover }) => ack(handover?.(h)),
  }),
  declare('host.systemEnding', {
    /**
     * The window telling the serve host the system is ending (#1970): said with the window's full credential. An everyday one could
     * plant a false end that relabels a real crash as the system's (#1397)
     */
    rights: 'window',
    // The window of this machine telling its own host the system is ending (#1970); never through a link
    route: HUB,
    handler: async ({ cancelled }, { systemEnding }) => ack(systemEnding?.(cancelled === true)),
  }),
  declare('host.devTabCode', {
    /**
     * A dev browser tab asking the person to send as them (transport/dev-tabs.ts): the code is the host's and harmless to
     * hand out, the trust is the person's card, and the list and its take-back are the window's. Never widens a right
     */
    rights: 'everyday',
    // A dev browser tab's trust is its own host's (transport/dev-tabs.ts), as is the window's list of them; never through a link
    route: HUB,
    // The code goes to a tab holding the limited credential, which then asks through the person's card (host-requests.ts)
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
    // A limited caller's call is the card's (host-requests.ts); one that reaches here holds a full credential, already the person's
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
