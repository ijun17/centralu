import { declare, type Declaration } from '../../rpc/declare.js'
import type { LinkedHost } from './linked-host.js'
import { HUB, sessionInfo } from '../../links/routes.js'
import { rpcError } from '../../kernel/rpc-error.js'
import type { StartingHub } from '../session-start.js'
import type { SessionChildren } from '../sub-modules.js'

type RemoteContext = {
  readonly hubs?: { on?(client: number): StartingHub | undefined }
  readonly children: Pick<SessionChildren, 'startForHub'>
  readonly remote: { readonly linkedHost: Pick<LinkedHost, 'hostReader'> }
}

export const DECLARATIONS: readonly Declaration<RemoteContext>[] = [
  declare('agents.startForHub', {
    rights: 'link',
    route: { kind: 'machine', result: sessionInfo },
    handler: async (p, { hubs, children }, ctx) => {
      const hub = ctx ? hubs?.on?.(ctx.client) : undefined
      if (!hub) throw rpcError('Only a linked computer starts a session here, once it has offered itself on this connection.')
      const started = await children.startForHub(hub, p, ctx?.signal)
      if ('error' in started) throw rpcError(started.error)
      return { ...started.child, ...(started.note ? { note: started.note } : {}) }
    },
  }),
  declare('host.sessions', {
    rights: 'link',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { remote }) => remote.linkedHost.hostReader().sessions(),
  }),
  declare('host.readSession', {
    rights: 'link',
    route: HUB,
    handler: async ({ sessionId, limit, around, toolLines, maxChars, before, from }, { remote }) => {
      return remote.linkedHost.hostReader().read(sessionId, limit, {
        around,
        tools: toolLines,
        ...(maxChars !== undefined ? { maxChars } : {}),
        ...(before !== undefined ? { before } : {}),
        ...(from !== undefined ? { from } : {}),
      })
    },
  }),
  declare('host.recall', {
    rights: 'link',
    route: HUB,
    handler: async ({ query, limit }, { remote }) => {
      return remote.linkedHost.hostReader().recall(query, limit)
    },
  }),
]
