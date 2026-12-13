import type { HostHandover, HostLogon, NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import type { Store } from '../dev-services/store.js'
import type { Drain } from '../drain.js'
import { detectToken } from '../elevation.js'
import { HostRequests } from '../host-requests.js'
import { createMemoryProbe } from '../memory-probe.js'
import { credentialsReport, readCredentialFile, UsedCredentials, usedEvent, type FullCredential, type KeyCredential } from '../lifecycle/serve-credentials.js'
import { UsedCredentialsFile, usedCredentialsPath } from '../lifecycle/used-credentials-file.js'
import { Router, type RoutedMachine } from '../links/router.js'
import { storeProjectOrder } from '../links/stored.js'
import { realOs } from '../os/real.js'
import { createRpcHandler, METHOD_RIGHTS, ROUTES } from '../rpc.js'
import { DevTabs } from '../transport/dev-tabs.js'
import { HostServer, type HostServerOptions } from '../transport/server.js'
import type { HostMembers, RpcServices } from './whole-host.js'

/** What the window's door is made with */
export type WindowHostDeps = {
  members: HostMembers
  adapters: Map<ToolName, AgentAdapter>
  /** The services the handlers reach besides those made here */
  services: Omit<RpcServices, 'requests' | 'handover' | 'serveCredentials' | 'devTabs'>
  store: Store
  /** Where a card a limited credential's call raises is told */
  emit: (e: NormalizedEvent) => void
  /** The links: a call naming another machine's session goes there, and a machine that follows this hub may be updated idle (#1508) */
  links: { all(): Iterable<RoutedMachine>; followsHub(machineId: string): boolean }
  /** A stop that drains first waits for running RPCs, within a bound (`host.stop {ifIdle}`, drain.ts) */
  drain: Drain
  /** How this host was started: a `centralu serve` host and its full credentials (#1405), the keeper's front door (#1711) */
  launch: { startedByServe: boolean; serveState: string | undefined; frontDoor: string | undefined }
  server: Pick<HostServerOptions, 'port' | 'token' | 'allowedOrigins' | 'http' | 'build' | 'updateContinued'>
  /** Whether applying an update now is what Automatic updates would do (#1509) */
  updateAtRest: () => boolean
  /** A window's connection ended: what it held is let go */
  clientGone: (client: number) => void
}

/** The window's door: the router in front of the handlers, the server, and the calls waiting for the person */
export type WindowHost = ReturnType<typeof windowHost>

/**
 * The window's door (docs/architecture.md §4): the router stands in front of the RPC handler and sends a call that names another
 * machine's session, project or terminal there; every other call reaches the handler. With no machine linked it passes everything
 * through. The server listens later, in the start's order.
 */
export function windowHost(deps: WindowHostDeps) {
  const { launch, members } = deps
  const os = realOs()
  const readText = (f: string): string => os.files.readFileSync(f, 'utf8')
  /** The dev browser tabs the person trusted (transport/dev-tabs.ts); a `centralu serve` host has no dev browser tab to trust */
  const devTabs = launch.startedByServe || launch.serveState ? undefined : new DevTabs()
  /**
   * The limited credential's calls that wait for the person (#1405, host-requests.ts): raised while a window that shows
   * them is attached, run through the router once allowed, as a call this host serves (a drain before a stop refuses or cuts it)
   */
  /** What this host and its windows hold, a line a minute while switched on (#2792, memory-probe.ts); off, one check a minute */
  const memoryProbe = createMemoryProbe()
  memoryProbe.start()
  const requests: HostRequests = new HostRequests({
    emit: deps.emit,
    trashFlow: (askHost, rpc) => members.archive.asking(askHost, rpc),
    rpc: (method, params, ctx) => deps.drain.track(`request ${method}`, () => router.handle(method, params, ctx)),
    canShow: (): boolean => server.showsHostRequests(),
    // Which session a session credential's card says asked (#1405)
    sessionName: (sessionId) => members.table.sessionInfo(sessionId)?.name ?? null,
    ...(devTabs ? { devTabs } : {}),
  })
  /** The full credentials a socket said hello with on this host, for `host.credentials` once they are gone (#1405) */
  const usedCredentials = new UsedCredentials()
  /** And the file that keeps them across a restart of this host, beside `serve.json` (#1712); read back here, before any hello */
  const usedCredentialsFile = launch.serveState ? new UsedCredentialsFile(usedCredentialsPath(launch.serveState, os), usedCredentials, os) : null
  usedCredentialsFile?.load()
  /** What a serve in the person's Windows sign-in last said about taking over from this host (#1224, `host.handover`) */
  let handover: HostHandover | null = null
  const router: Router = new Router({
    routes: ROUTES,
    local: createRpcHandler(members, deps.adapters, {
      ...deps.services,
      // A serve host's full credentials, for the hub's machine row between links (#1405, `host.credentials`), and those a socket said hello with here that went since
      serveCredentials: (nonce) => {
        if (!launch.serveState) return null
        // What another host of this folder wrote since this one started (a swap's overlap, #1712)
        usedCredentialsFile?.refresh()
        // A record of a credential that serve.json no longer names is noted withdrawn, and dropped a week after (#1712)
        const settle = (listed: readonly { id: string; verifier?: string; publicKey?: string }[]) => (usedCredentialsFile ? usedCredentialsFile.settle(listed) : usedCredentials.settle(listed, Date.now()))
        return credentialsReport(launch.serveState, readText, usedCredentials, nonce, settle)
      },
      ...(devTabs ? { devTabs } : {}),
      // A sign-in's serve says it waits to take over, or gave up (#1224): kept for every hello, and told to who is connected
      handover: (h) => {
        handover = h
        server.broadcast({ type: 'host_handover', handover: h })
      },
      requests,
      memoryProbe,
    }),
    machines: () => deps.links.all(),
    order: storeProjectOrder(deps.store),
  })
  /*
   * Whether this host runs with administrator rights (#702), for every hello: asked once, while the rest starts, and
   * awaited before the server listens (a few tens of milliseconds for `whoami` on Windows, bounded), so the first hello
   * a hub gets already says it. A hello carries nothing only if `whoami` did not answer within the bound
   */
  let elevated: boolean | null = null
  // And on Windows which logon it runs in (#1224): one `whoami` answers both
  let logon: HostLogon | null = null
  const elevation = detectToken().then((t) => {
    elevated = t.elevated
    logon = t.logon
    if (t.elevated) console.error('[agent-host] this host runs with administrator rights (an elevated token, or root): so does every agent it starts')
    if (t.logon === 'network') {
      console.error(
        '[agent-host] this host runs in a network logon (started over ssh), not in the Windows sign-in: Git here cannot use a sign-in saved in Windows Credential Manager',
      )
    }
  })
  /**
   * A full credential, or a hub's key entry (#1711), is about to be let in (#1712): its first use on this host is written down in the file, then the
   * hubs linked to it are told at once, over their open links and without waiting for them. A hub whose link is down reads
   * it at its next `host.credentials` (the file is read back by a restarted host)
   */
  function onFullHello(c: FullCredential | KeyCredential): void {
    const first = usedCredentials.saw(c)
    if (!first) return
    usedCredentialsFile?.add(first)
    server.tellHubs(usedEvent(first))
  }
  const serveState = launch.serveState
  const server = new HostServer({
    ...deps.server,
    ...(launch.startedByServe ? { servedBy: 'serve' as const } : {}),
    /*
     * A `centralu serve` host that takes verifiers (#1405): what it was handed is its key, and the full credentials are
     * the ones serve.json names, read at each hello (lifecycle/serve-credentials.ts)
     */
    ...(serveState
      ? { fullCredentials: () => readCredentialFile(serveState, readText), onFullHello: (c: FullCredential | KeyCredential) => onFullHello(c) }
      : {}),
    // What a hub's key pairing signs as this host's address under a keeper: the front door's, not the inner port (#1711)
    ...(launch.frontDoor !== undefined ? { frontDoor: launch.frontDoor } : {}),
    onRpc: router.handle,
    // A limited call that cannot be undone waits for the person's card (#1405)
    onAsk: (method, params, from, signal): Promise<unknown> => requests.ask(method, params, from, signal),
    ...(devTabs ? { devTabs } : {}),
    // What a conditional right reads of this host (method-rights.ts): an idle update of a machine that follows this hub (#1508), and whether applying an update is what Automatic updates would do now (#1509)
    rights: METHOD_RIGHTS,
    rightsHost: {
      followsHub: (machineId) => deps.links.followsHub(machineId),
      updateAtRest: () => deps.updateAtRest(),
      // How a session runs is changed only from above it, by the role table the `sessions model` tool keeps too (#2749)
      changeRefused: (caller, target) => members.tools.changeRefused(caller, target),
    },
    // A card nobody can see is withdrawn once no window shows them for a while (host-requests.ts)
    onShowing: (count) => requests.showingChanged(count),
    // A session credential names one of this host's sessions, or it is refused at hello (#1405)
    knowsSession: (sessionId) => members.table.sessionInfo(sessionId) !== undefined,
    onClientGone: deps.clientGone,
    // Whether it runs with administrator rights, and which Windows logon, for a hub linked to it (#702, #1224); asked above
    elevated: () => elevated,
    logon: () => logon,
    handover: () => handover,
    drain: deps.drain,
  })
  return {
    router,
    server,
    /** Asked once as the host starts; the start waits for it, within a bound, before listen */
    elevation,
  }
}
