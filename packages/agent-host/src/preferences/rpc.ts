import { declare, type Declaration } from '../rpc/declare.js'
import type { CallContext } from '../transport/server.js'
import type { MachinesPort } from '../machines/port.js'
import { prefsWiden, switchedOn } from '../transport/method-rights.js'
import { HUB } from '../links/routes.js'
import { withoutLook, sleepAfterOf, type AgentVersions, type RpcParams, type UiPreferences } from '@cc/protocol'
import { requireService } from '../kernel/rpc-error.js'
import { setPreferences } from './hub-settings.js'
import type { PageFiles } from './pages.js'
import type { UiPreferenceStore } from './ui-preferences.js'

type PreferencesContext = {
  readonly prefs: Pick<UiPreferenceStore, 'uiPreferences' | 'setUiPreferences' | 'hubStamp' | 'hostId'>
  pages?: PageFiles
  hubs?: { on?(client: number): { id: string; name: string } | undefined }
  machines?: Pick<MachinesPort, 'linksMachines' | 'offerHubSettings'>
  agentVersions?: { current(): AgentVersions }
}

const LOOKS = ['themeMode', 'themeDark', 'themeLight', 'pages'] as const

function changePreferences({ hubs, machines, pages, prefs }: PreferencesContext, { patch, stamp }: RpcParams<'prefs.set'>, ctx: CallContext | undefined): UiPreferences {
  const fromHub = ctx !== undefined && hubs?.on?.(ctx.client) !== undefined
  const { saved, handOn } = setPreferences(prefs, patch, { stamp, fromHub, linksMachines: machines?.linksMachines?.() ?? false })
  if (LOOKS.some((key) => patch[key] !== undefined)) {
    pages?.follow(saved)
    pages?.changed()
  }
  if (handOn) void machines?.offerHubSettings?.()
  return saved
}

const pageFiles = ({ pages }: PreferencesContext): PageFiles => requireService(pages, 'Pages and themes are unavailable')

export const DECLARATIONS: readonly Declaration<PreferencesContext>[] = [
  declare('prefs.get', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { prefs }) => prefs.uiPreferences(),
  }),
  declare('prefs.set', {
    rights: { asks: prefsWiden, when: 'it sets the agent depth, turns updating the agent CLIs on, or turns approval notifications or their sound off' },
    route: HUB,
    handler: async (p, host, ctx) => changePreferences(host, p, ctx),
  }),
  declare('agents.setSleepPolicy', {
    rights: 'everyday',
    route: { kind: 'machine' },
    handler: async ({ afterMinutes }, host, ctx) => ({ afterMinutes: sleepAfterOf(changePreferences(host, { patch: { sleepAfterMinutes: afterMinutes } }, ctx)) }),
  }),
  declare('agents.setAutoApplyVersions', {
    rights: { asks: switchedOn('enabled'), when: 'it turns updating the agent CLIs on' },
    route: { kind: 'machine' },
    handler: async ({ enabled }, host, ctx) => {
      const versions = requireService(host.agentVersions, 'Agent version checks are unavailable')
      changePreferences(host, { patch: { updateAgentClis: enabled } }, ctx)
      return versions.current()
    },
  }),
  declare('pages.list', { rights: 'everyday', route: HUB, handler: (_p, host) => pageFiles(host).list() }),
  declare('pages.remove', {
    rights: 'everyday',
    route: HUB,
    handler: async ({ name }, host, ctx) => {
      const keptAt = await pageFiles(host).remove(name)
      const patch = withoutLook(host.prefs.uiPreferences(), name)
      if (keptAt !== null && Object.keys(patch).length > 0) changePreferences(host, { patch }, ctx)
      return { keptAt }
    },
  }),
  declare('pages.ask', { rights: 'everyday', route: HUB, handler: async ({ name }, host) => ({ says: await pageFiles(host).ask(name) }) }),
  declare('pages.answer', {
    rights: 'window',
    route: HUB,
    handler: async ({ requestId, says }, host) => {
      pageFiles(host).answer(requestId, says)
      return { ok: true }
    },
  }),
]
