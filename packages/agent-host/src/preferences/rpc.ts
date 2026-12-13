import { declare, type Declaration } from '../rpc/declare.js'
import type { MachinesPort } from '../machines/port.js'
import { prefsWiden } from '../transport/method-rights.js'
import { HUB } from '../links/routes.js'
import { RpcMethods } from '@cc/protocol'
import { requireService } from '../kernel/rpc-error.js'
import { setPreferences } from './hub-settings.js'
import type { ThemeFiles } from './themes.js'
import type { UiPreferenceStore } from './ui-preferences.js'

type PreferencesContext = {
  readonly prefs: Pick<UiPreferenceStore, 'uiPreferences' | 'setUiPreferences' | 'hubStamp' | 'hostId'>
  themes?: ThemeFiles
  hubs?: { on?(client: number): { id: string; name: string } | undefined }
  machines?: Pick<MachinesPort, 'linksMachines' | 'offerHubSettings'>
}

const NO_THEMES = 'Theme files are unavailable'

export const DECLARATIONS: readonly Declaration<PreferencesContext>[] = [
  declare('prefs.get', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { prefs }) => prefs.uiPreferences(),
  }),
  declare('prefs.set', {
    rights: { asks: prefsWiden, when: 'it sets the agent depth, or turns approval notifications or their sound off' },
    route: HUB,
    handler: async (p, { hubs, machines, prefs }, ctx) => {
      const fromHub = ctx !== undefined && hubs?.on?.(ctx.client) !== undefined
      const { saved, handOn } = setPreferences(prefs, p.patch, { stamp: p.stamp, fromHub, linksMachines: machines?.linksMachines?.() ?? false })
      if (handOn) void machines?.offerHubSettings?.()
      return saved
    },
  }),
  declare('themes.list', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { themes }) => requireService(themes, NO_THEMES).list(),
  }),
  declare('themes.save', {
    rights: 'everyday',
    route: HUB,
    handler: async ({ id, content }, { themes }) => {
      return requireService(themes, NO_THEMES).save(id, content)
    },
  }),
  declare('themes.import', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { themes }) => requireService(themes, NO_THEMES).importFrom(RpcMethods['themes.import'].params.parse(p).path),
  }),
  declare('themes.remove', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { themes }) => {
      const keptAt = await requireService(themes, NO_THEMES).remove(RpcMethods['themes.remove'].params.parse(p).id)
      return { removed: keptAt !== null, keptAt }
    },
  }),
  declare('themes.resolve', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { themes }) => ({ path: requireService(themes, NO_THEMES).pathOf(RpcMethods['themes.resolve'].params.parse(p).id) }),
  }),
]
