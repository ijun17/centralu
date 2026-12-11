import { declare, type Declaration } from '../rpc/declare.js'
import { updateAsks } from '../transport/method-rights.js'
import { HUB } from '../links/routes.js'
import { RpcMethods, hubAutoOf, type HubOffer } from '@cc/protocol'
import { requireService } from '../kernel/rpc-error.js'
import type { MailAcross } from '../mail/port.js'
import type { UiPreferenceStore } from '../preferences/port.js'
import type { AppsAcrossDoor } from '../apps/port.js'
import type { MachinesPort } from './port.js'

/** The RPC methods of machines (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

/**
 * What the handlers reach: the links, the hubs that offered on a connection, whether mail and apps cross, and this host's
 * preferences (the services of rpc/whole-host.ts `RpcServices` it names; that file takes the assembly, which builds this module)
 */
type MachinesContext = {
  readonly prefs: Pick<UiPreferenceStore, 'setUiPreferences' | 'uiPreferences'>
  machines?: MachinesPort
  hubs?: { offer(client: number, o: HubOffer): void; appsOn?(client: number): { id: string; name: string } | undefined }
  mailAcross?: Pick<MailAcross, 'hostId'>
  appsAcross?: AppsAcrossDoor
}

const NO_MACHINES = 'Linked machines are unavailable on this host'

export const DECLARATIONS: readonly Declaration<MachinesContext>[] = [
  declare('machines.list', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    // Linked machines (#82). The hub's own: the router never forwards these (their routes are `HUB`)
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
    /**
     * It only narrows: a credential there is withdrawn, and nothing gains access by it. The holder pairs again (a hub at
     * its next link, the window at its next start); the same user could run `serve --revoke` over ssh anyway
     */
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
      /*
       * A limited caller's update that went without a card (#1508, method-rights.ts; the transport's verdict, not judged again here)
       * stops no session it cannot see and gives up once automatic updates go off, as the hub's own catch-up does
       */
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
    /** Ends an update's wait for the sessions there (#1399): the update fails and nothing is switched, as Disconnect only narrows */
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (p: unknown, { machines }) => requireService(machines, NO_MACHINES).cancelUpdate(RpcMethods['machines.cancelUpdate'].params.parse(p).machineId),
  }),
  declare('machines.hubAuto', {
    /** Reads the switch, or turns it on or off: neither asks (owner decision 2026-11-05) */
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
    // Whether a hub's auto session's child here runs auto (#1273): the hub reads it before it decides on its card
    handler: async (_p: unknown, { prefs }) => ({ allowed: hubAutoOf(prefs.uiPreferences()) }),
  }),
  declare('host.setHubAuto', {
    rights: 'link',
    route: HUB,
    // Who else holds full access here (#1405): the hub's machine row reads it between links
    // The hub's Settings → Machines sets it for a machine with no window of its own (#1273)
    handler: async (p, { prefs }) => ({ allowed: hubAutoOf(prefs.setUiPreferences({ hubAuto: p.allowed }).saved) }),
  }),
  declare('host.hubOffer', {
    rights: 'link',
    // A hub offering itself to this host (#550): answered here, never passed on
    route: HUB,
    handler: async (p, { hubs, mailAcross, appsAcross }, ctx) => {
      const offer = p
      if (hubs && ctx) hubs.offer(ctx.client, offer)
      // This host takes mail from the hub (#2067 item 2); `host` names this host's sessions in its mail, which the hub's Tasks reads in the hub's terms (#2268)
      return {
        ok: true as const,
        ...(mailAcross && hubs ? { mail: true, mailKinds: true, host: mailAcross.hostId } : {}),
        ...(appsAcross && hubs?.appsOn ? { apps: true } : {}),
      }
    },
  }),
]
