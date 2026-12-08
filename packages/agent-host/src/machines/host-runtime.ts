import type { NormalizedEvent } from '@cc/protocol'
import type { Store } from '../dev-services/store.js'
import { linkPort } from '../links/link-port.js'
import { LinkedHubs, type LinkedHubsDeps } from '../links/linked-hubs.js'
import { ReverseCallTable } from '../links/reverse-calls.js'
import type { RpcHandler } from '../links/router.js'
import { recordStartingHub } from '../links/starting-hub.js'
import { hubSelfId } from '../links/self-id.js'
import { linkDepsFor } from '../links/stored.js'
import type { SessionLayout } from '../sessions/port.js'
import type { SessionRemote } from '../sessions/remote/index.js'
import { readHubAuto } from './hub-auto.js'
import { installScript, remoteRuntime } from './install.js'
import type { MachineDeps } from './linked-machine-life.js'
import { Links } from './links-registry.js'
import type { MachineFlow } from './machine-flow.js'

/** What the host's links are made with */
export type MachinesHostDeps = {
  store: Store
  /** This hub's release, as offered to every machine */
  hub: MachineDeps['hub']
  /** Where a machine's events go to the screens, and its terminals' frames */
  push: (e: NormalizedEvent) => void
  terminal: MachineDeps['terminal']
  log: (line: string) => void
  /** This computer's name as a linked machine shows who sent its session an instruction */
  selfName: () => string
  /** A call back on a connection a hub offered on (`HostServer.call`), and the router a window's calls reach */
  callClient: LinkedHubsDeps['call']
  call: RpcHandler
  /** The sessions' side of the links: the Assistant hears a machine's events and reads its sessions, the grid keeps a machine's panels */
  sessions: {
    remote: Pick<SessionRemote, 'linkedHost' | 'reader'>
    layout: Pick<SessionLayout, 'useLinkedSessions' | 'useLinkedApps'>
    texts: Parameters<SessionRemote['reader']>[1]['texts']
    listedProject: Parameters<SessionRemote['reader']>[1]['listedProject']
  }
  mailSwitch: MachineDeps['mailSwitch']
  /** What the person asked for here and a machine did not do (#2330) reaches them as Centralu's notice in the Inbox */
  tellPerson: MachineDeps['tellPerson']
  /** A machine answered this hub's offer, told with the hubs linked to this host */
  onOfferAnswered: (hubs: LinkedHubs) => NonNullable<MachineDeps['onOfferAnswered']>
  hubSettings: NonNullable<MachineDeps['hubSettings']>
  autoUpdate: NonNullable<MachineDeps['autoUpdate']>
}

/** The host's links: the machines it links, the hubs that link it, and what a machine may call here */
export type MachinesHost = ReturnType<typeof machinesHost>

/**
 * Linked machines (#82, docs/plans/remote-hub.md): this host is the hub for its own UI, and reaches the hosts of other
 * machines the person linked, each over the person's own ssh. The links start after listen, so a slow ssh never holds up
 * the window.
 */
export function machinesHost(flow: MachineFlow, deps: MachinesHostDeps) {
  const { store } = deps
  /*
   * The other side of the links (#550): the hubs linked to this host that let its sessions ask their projects, each called
   * back on the connection it offered on (`HostServer.call`). Made first: the links' `onOfferAnswered` wires them (`appsBackOn`)
   */
  const hubs: LinkedHubs = new LinkedHubs({
    call: deps.callClient,
    // A session a hub created here before it offered: recorded under it once it does (#2067)
    record: (sessionId, hub) => recordStartingHub(store.settings, sessionId, hub),
    settings: store.settings,
    machines: () => store.machines.listLinkedMachines().map((m) => m.id),
  })
  // What a linked machine may call on this hub (#550): mail and apps put theirs in the link's table
  const reverseCalls = new ReverseCallTable()
  const { linkedHost } = deps.sessions.remote
  const links = new Links(
    linkDepsFor(store, {
      hub: deps.hub,
      // The Assistant also hears a machine's events: a report it asked for waits on a turn there (#82 phase 4)
      broadcast: (e) => {
        deps.push(e)
        linkedHost.observeLinked(e)
      },
      terminal: deps.terminal,
      installer: { runtime: remoteRuntime, script: installScript },
      log: deps.log,
      // A child start_agent started on a machine names the session here that started it as its `askedBy` (#1038); the window draws it in that machine's project and points to it from that session (#1416)
      ownerOf: (sessionId) => linkedHost.remoteAgentParent(sessionId),
      // The reverse direction (#550, docs/plans/remote-hub.md §12.7): who this hub is, offered to a machine whose switch is on
      hubSelf: () => ({ id: hubSelfId(store), name: deps.selfName() }),
      hubMail: true,
      // This hub's apps used by the agents its sessions started on a machine (#1938, §13.5)
      hubApps: true,
      // A machine that took this hub's mail at a connect hears what became of mail that crossed while it was away (#2067); a session whose app call a host refused while away hears it is back
      onOfferAnswered: deps.onOfferAnswered(hubs),
      tellPerson: deps.tellPerson,
      mailSwitch: deps.mailSwitch,
      // When agents compact, how deep and how many: this hub's settings govern the machines it links (#1376, #2621)
      hubSettings: deps.hubSettings,
      // Automatic updates cover the linked machines too (#1508): one on an older release follows this hub's version; none starts while this host drains to stop
      autoUpdate: deps.autoUpdate,
      reverse: reverseCalls.answer,
    } satisfies Omit<MachineDeps, 'mirror' | 'registry' | 'tunnelFor' | 'projectDeletes'>),
  )
  deps.sessions.layout.useLinkedSessions((id) => links.knowsSession(id))
  // Grid panels of a linked machine's apps are kept while that machine, and a project app's project, are known (#82)
  deps.sessions.layout.useLinkedApps({ linked: (id) => links.linked(id), projectMachine: (id) => links.projectMachine(id) })
  // The Assistant's machine commands change them, behind the person's card where it matters (#1219)
  flow.useOps(links)
  return {
    hubs,
    reverseCalls,
    links,
    // The Assistant reaches every linked machine's sessions too, each through its own machine (#82 phase 4)
    reader: deps.sessions.remote.reader(linkPort(() => links.all(), deps.call), { texts: deps.sessions.texts, listedProject: deps.sessions.listedProject, readHubAuto }),
  }
}
