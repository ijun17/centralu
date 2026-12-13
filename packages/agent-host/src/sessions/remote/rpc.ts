import { declare, type Declaration } from '../../rpc/declare.js'
import type { LinkedHost } from './linked-host.js'
import { HUB } from '../../links/routes.js'

export const DECLARATIONS: readonly Declaration<{ readonly remote: { readonly linkedHost: Pick<LinkedHost, 'hostReader'> } }>[] = [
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
