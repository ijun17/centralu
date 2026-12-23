import { declare, type Declaration } from '../rpc/declare.js'
import { updateAsks } from '../transport/method-rights.js'
import { HUB } from '../links/routes.js'
import { RpcMethods, hubAutoOf, type HubOffer } from '@cc/protocol'
import { requireService } from '../kernel/rpc-error.js'
import type { MailAcross } from '../mail/port.js'
import type { UiPreferenceStore } from '../preferences/port.js'
import type { MiniappsAcrossDoor } from '../miniapps/port.js'
import type { MachinesPort } from './port.js'

type MachinesContext = {
  readonly prefs: Pick<UiPreferenceStore, 'setUiPreferences' | 'uiPreferences'>
  machines?: MachinesPort
  hubs?: { offer(client: number, o: HubOffer): void; appsOn?(client: number): { id: string; name: string } | undefined }
  mailAcross?: Pick<MailAcross, 'hostId'>
  appsAcross?: MiniappsAcrossDoor
}

const NO_MACHINES = 'Linked machines are unavailable on this host'

export const DECLARATIONS: readonly Declaration<MachinesContext>[] = [
  declare('machines.list', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { machines }) => machines?.list() ?? [],
  }),
  declare('machines.add', {
    rights: 'asks',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { machines }) => {
      return requireService(machines, NO_MACHINES).add(RpcMethods['machines.add'].params.parse(p))
    },
  }),
  declare('machines.sshHosts', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { machines }) => requireService(machines, NO_MACHINES).sshHosts(),
  }),
  declare('machines.probe', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { machines }) => requireService(machines, NO_MACHINES).probe(RpcMethods['machines.probe'].params.parse(p).sshTarget),
  }),
  declare('machines.remove', {
    rights: 'asks',
    route: HUB,
    handler: async ({ machineId }, { machines }) => {
      await requireService(machines, NO_MACHINES).remove(machineId)
      return { ok: true as const }
    },
  }),
  declare('machines.reconnect', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { machines }) => requireService(machines, NO_MACHINES).reconnect(RpcMethods['machines.reconnect'].params.parse(p).machineId),
  }),
  declare('machines.disconnect', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { machines }) => requireService(machines, NO_MACHINES).disconnect(RpcMethods['machines.disconnect'].params.parse(p).machineId),
  }),
  declare('machines.revokeCredential', {
    rights: 'everyday',
    route: HUB,
    handler: async ({ machineId, credentialId }, { machines }) => {
      return requireService(machines, NO_MACHINES).revokeCredential(machineId, credentialId)
    },
  }),
  declare('machines.setAutoReconnect', {
    rights: 'everyday',
    route: HUB,
    handler: async ({ machineId, autoReconnect }, { machines }) => {
      return requireService(machines, NO_MACHINES).setAutoReconnect(machineId, autoReconnect)
    },
  }),
  declare('machines.acceptVersions', {
    rights: 'asks',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { machines }) => requireService(machines, NO_MACHINES).acceptVersions(RpcMethods['machines.acceptVersions'].params.parse(p).machineId),
  }),
  declare('machines.install', {
    rights: 'asks',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { machines }) => requireService(machines, NO_MACHINES).install(RpcMethods['machines.install'].params.parse(p).machineId),
  }),
  declare('machines.update', {
    rights: {
      asks: updateAsks,
      when: "`when` is `now`, or the hub's automatic updates are off, or the machine does not run an older release that the update brings to the hub's own version",
    },
    route: HUB,
    handler: async ({ machineId, when }, { machines }, ctx) => {
      const unasked = ctx?.covered === true
      return requireService(machines, NO_MACHINES).update(machineId, { when: when ?? 'idle', ...(unasked ? { unasked } : {}) })
    },
  }),
  declare('machines.rollback', {
    rights: 'asks',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { machines }) => requireService(machines, NO_MACHINES).rollback(RpcMethods['machines.rollback'].params.parse(p).machineId),
  }),
  declare('machines.uninstall', {
    rights: 'asks',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { machines }) => requireService(machines, NO_MACHINES).uninstall(RpcMethods['machines.uninstall'].params.parse(p).machineId),
  }),
  declare('machines.autostart', {
    rights: 'asks',
    route: HUB,
    handler: async ({ machineId, on }, { machines }) => {
      return requireService(machines, NO_MACHINES).autostart(machineId, on)
    },
  }),
  declare('machines.activity', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { machines }) => ({ activity: await requireService(machines, NO_MACHINES).activity(RpcMethods['machines.activity'].params.parse(p).machineId) }),
  }),
  declare('machines.cancelUpdate', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { machines }) => requireService(machines, NO_MACHINES).cancelUpdate(RpcMethods['machines.cancelUpdate'].params.parse(p).machineId),
  }),
  declare('machines.hubAuto', {
    rights: 'everyday',
    route: HUB,
    handler: async ({ machineId, allowed }, { machines }) => {
      return { state: await requireService(machines, NO_MACHINES).hubAuto(machineId, allowed) }
    },
  }),
  declare('host.hubAuto', {
    rights: 'link',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { prefs }) => ({ allowed: hubAutoOf(prefs.uiPreferences()) }),
  }),
  declare('host.setHubAuto', {
    rights: 'link',
    route: HUB,
    handler: async (p, { prefs }) => ({ allowed: hubAutoOf(prefs.setUiPreferences({ hubAuto: p.allowed }).saved) }),
  }),
  declare('host.hubOffer', {
    rights: 'link',
    route: HUB,
    handler: async (p, { hubs, mailAcross, appsAcross }, ctx) => {
      const offer = p
      if (hubs && ctx) hubs.offer(ctx.client, offer)
      return {
        ok: true as const,
        ...(mailAcross && hubs ? { mail: true, mailKinds: true, host: mailAcross.hostId } : {}),
        ...(appsAcross && hubs?.appsOn ? { apps: true } : {}),
        trash: true,
      }
    },
  }),
]
