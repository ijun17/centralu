import { declare, type Declaration } from '../../rpc/declare.js'
import type { WholeHostContext } from '../../rpc/whole-host.js'
import { HUB } from '../../links/routes.js'

/** The RPC methods of sessions/remote (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

export const DECLARATIONS: readonly Declaration<WholeHostContext>[] = [
  declare('host.sessions', {
    rights: 'link',
    // The hub's own sessions; the hub's Assistant asks each machine's directly (links/linked-sessions.ts, plan §12)
    route: HUB,
    raw: true,
    // What a hub's Assistant reads of this host's sessions (#82 phase 4, docs/plans/remote-hub.md §12)
    handler: async (_p: unknown, { mgr }) => mgr.linkedHost.hostReader().sessions(),
  }),
  declare('host.readSession', {
    rights: 'link',
    route: HUB,
    handler: async ({ sessionId, limit, around, toolLines, maxChars, before, from }, { mgr }) => {
      return mgr.linkedHost.hostReader().read(sessionId, limit, {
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
    handler: async ({ query, limit }, { mgr }) => {
      return mgr.linkedHost.hostReader().recall(query, limit)
    },
  }),
]
