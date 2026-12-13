import type { NormalizedEvent } from '@cc/protocol'
import type { Store } from '../dev-services/store.js'
import { linkPort } from '../links/link-port.js'
import { LinkedHubs, type LinkedHubsDeps } from '../links/linked-hubs.js'
import { ReverseCallTable } from '../links/reverse-calls.js'
import type { RpcHandler } from '../links/router.js'
import { recordStartingHub } from '../links/starting-hub.js'
import { hubSelfId } from '../links/self-id.js'
import { linkDepsFor, type StoredLinkDeps } from '../links/stored.js'
import type { SessionLayout } from '../sessions/port.js'
import type { SessionRemote } from '../sessions/remote/index.js'
import { installScript, remoteRuntime } from './install.js'
import type { MachineDeps } from './linked-machine-life.js'
import { Links } from './links-registry.js'
import type { MachineFlow } from './machine-flow.js'

export type MachinesHostDeps = {
  store: Store
  hub: MachineDeps['hub']
  push: (e: NormalizedEvent) => void
  terminal: MachineDeps['terminal']
  log: (line: string) => void
  selfName: () => string
  callClient: LinkedHubsDeps['call']
  call: RpcHandler
  sessions: {
    remote: Pick<SessionRemote, 'linkedHost' | 'reader'>
    layout: Pick<SessionLayout, 'links'>
    texts: Parameters<SessionRemote['reader']>[1]['texts']
    listedProject: Parameters<SessionRemote['reader']>[1]['listedProject']
  }
  mailSwitch: MachineDeps['mailSwitch']
  tellPerson: MachineDeps['tellPerson']
  onOfferAnswered: (hubs: LinkedHubs) => NonNullable<MachineDeps['onOfferAnswered']>
  hubSettings: NonNullable<MachineDeps['hubSettings']>
  autoUpdate: NonNullable<MachineDeps['autoUpdate']>
}

export type MachinesHost = ReturnType<typeof machinesHost>

export function machinesHost(flow: MachineFlow, deps: MachinesHostDeps) {
  const { store } = deps
  const hubs: LinkedHubs = new LinkedHubs({
    call: deps.callClient,
    record: (sessionId, hub) => recordStartingHub(store.settings, sessionId, hub),
    settings: store.settings,
    machines: () => store.machines.listLinkedMachines().map((m) => m.id),
  })
  const reverseCalls = new ReverseCallTable()
  const { linkedHost } = deps.sessions.remote
  const links = new Links(
    linkDepsFor(store, {
      hub: deps.hub,
      broadcast: (e) => {
        deps.push(e)
        linkedHost.observeLinked(e)
      },
      terminal: deps.terminal,
      installer: { runtime: remoteRuntime, script: installScript },
      log: deps.log,
      ownerOf: (sessionId) => linkedHost.remoteAgentParent(sessionId),
      hubSelf: () => ({ id: hubSelfId(store), name: deps.selfName() }),
      hubMail: true,
      hubApps: true,
      onOfferAnswered: deps.onOfferAnswered(hubs),
      tellPerson: deps.tellPerson,
      mailSwitch: deps.mailSwitch,
      hubSettings: deps.hubSettings,
      autoUpdate: deps.autoUpdate,
      reverse: reverseCalls.answer,
    } satisfies Omit<MachineDeps, StoredLinkDeps>),
  )
  deps.sessions.layout.links.set(links)
  flow.ops.set(links)
  return {
    hubs,
    reverseCalls,
    links,
    reader: deps.sessions.remote.reader(linkPort(() => links.all(), deps.call), { texts: deps.sessions.texts, listedProject: deps.sessions.listedProject }),
  }
}
