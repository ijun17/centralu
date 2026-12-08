import { declare, type Declaration } from '../rpc/declare.js'
import type { MachinesPort } from '../machines/port.js'
import { prefsWiden } from '../transport/method-rights.js'
import { HUB } from '../links/routes.js'
import { RpcMethods } from '@cc/protocol'
import { rpcError } from '../kernel/rpc-error.js'
import { setPreferences } from './hub-settings.js'
import type { ThemeFiles } from './themes.js'
import type { UiPreferenceStore } from './ui-preferences.js'

/** The RPC methods of preferences (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

/**
 * What the handlers reach: this host's preferences, the themes folder, the hubs that offered on a connection and the links
 * told of a hub setting (the services of rpc/whole-host.ts `RpcServices` it names; that file takes the assembly, which builds this module)
 */
type PreferencesContext = {
  mgr: { readonly prefs: Pick<UiPreferenceStore, 'uiPreferences' | 'setUiPreferences' | 'hubStamp' | 'hostId'> }
  themes?: ThemeFiles
  hubs?: { on?(client: number): { id: string; name: string } | undefined }
  machines?: Pick<MachinesPort, 'linksMachines' | 'offerHubSettings'>
}

const requireThemes = (themes: PreferencesContext['themes']): ThemeFiles => {
  if (!themes) throw rpcError('Theme files are unavailable')
  return themes
}

export const DECLARATIONS: readonly Declaration<PreferencesContext>[] = [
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
