import { declare, type Declaration } from '../declare.js'
import type { WholeHostContext } from '../whole-host.js'
import { prefsWiden } from '../../transport/method-rights.js'
import { HUB } from '../../links/routes.js'
import { RpcMethods } from '@cc/protocol'
import { rpcError } from '../../kernel/rpc-error.js'
import { setPreferences } from '../../links/hub-settings.js'
import type { ThemeFiles } from '../../themes.js'

/** The RPC methods of preferences (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

const requireThemes = (themes: WholeHostContext['themes']): ThemeFiles => {
  if (!themes) throw rpcError('Theme files are unavailable')
  return themes
}

export const DECLARATIONS: readonly Declaration<WholeHostContext>[] = [
  declare('prefs.get', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { mgr }) => mgr.prefs.uiPreferences(),
  }),
  declare('prefs.set', {
    rights: { asks: prefsWiden, when: 'it sets the agent ceiling or depth, or turns approval notifications or their sound off' },
    route: HUB,
    handler: async (p, { hubs, mgr, machines }, ctx) => {
      // The hub's agent settings govern the machines it links (#1376, #2621): they are told at once, and at every connect
      const fromHub = ctx !== undefined && hubs?.on?.(ctx.client) !== undefined
      const { saved, handOn } = setPreferences(mgr.prefs, p.patch, { stamp: p.stamp, fromHub, linksMachines: machines?.linksMachines?.() ?? false })
      if (handOn) void machines?.offerHubSettings?.()
      return saved
    },
  }),
  declare('themes.list', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { themes }) => requireThemes(themes).list(),
  }),
  declare('themes.save', {
    rights: 'everyday',
    route: HUB,
    handler: async ({ id, content }, { themes }) => {
      return requireThemes(themes).save(id, content)
    },
  }),
  declare('themes.import', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { themes }) => requireThemes(themes).importFrom(RpcMethods['themes.import'].params.parse(p).path),
  }),
  declare('themes.remove', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { themes }) => {
      const keptAt = await requireThemes(themes).remove(RpcMethods['themes.remove'].params.parse(p).id)
      return { removed: keptAt !== null, keptAt }
    },
  }),
  declare('themes.resolve', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { themes }) => ({ path: requireThemes(themes).pathOf(RpcMethods['themes.resolve'].params.parse(p).id) }),
  }),
]
