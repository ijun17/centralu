import type { HostHandover, HostLogon, NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import type { Store } from '../dev-services/store.js'
import type { Drain } from '../drain.js'
import type { HostToken } from '../elevation.js'
import { HostRequests } from '../host-requests.js'
import { createMemoryProbe } from '../memory-probe.js'
import type { LaunchEnv } from '../lifecycle/launch-env.js'
import { startStallWatch } from '../lifecycle/stall-watch.js'
import { credentialsReport, readCredentialFile, UsedCredentials, usedEvent, type FullCredential, type KeyCredential } from '../lifecycle/serve-credentials.js'
import { UsedCredentialsFile, usedCredentialsPath } from '../lifecycle/used-credentials-file.js'
import { Router, type RoutedMachine } from '../links/router.js'
import { storeProjectOrder } from '../links/stored.js'
import { windowsAround } from '../os/ask-windows.js'
import { realOs } from '../os/real.js'
import { createRpcHandler, METHOD_RIGHTS, ROUTES } from '../rpc.js'
import { raceTimeout } from '../timing.js'
import { AllowedPrograms, isKeptProgram, type KeptProgram } from '../transport/allowed-programs.js'
import { HostServer, type HostServerOptions } from '../transport/server.js'
import { FirstScreen } from './at-once.js'
import type { HostMembers, RpcServices } from './whole-host.js'

export type WindowHostDeps = {
  members: HostMembers
  adapters: Map<ToolName, AgentAdapter>
  services: Omit<RpcServices, 'firstScreen' | 'programsMayStart' | 'requests' | 'handover' | 'serveCredentials' | 'devTab' | 'programs'>
  pathKnown: Promise<unknown>
  store: Store
  emit: (e: NormalizedEvent) => void
  links: { all(): Iterable<RoutedMachine>; followsHub(machineId: string): boolean }
  drain: Drain
  launch: Pick<LaunchEnv, 'startedBy' | 'startedByServe' | 'serveState' | 'mayTakeNextPort'>
  hostToken: Promise<HostToken>
  server: Pick<HostServerOptions, 'port' | 'token' | 'allowedOrigins' | 'http' | 'build' | 'updateContinued'>
  updateAtRest: () => boolean
  clientGone: (client: number) => void
}

export type WindowHost = ReturnType<typeof windowHost>

export function windowHost(deps: WindowHostDeps) {
  const { launch, members } = deps
  const os = realOs()
  const readText = (f: string): string => os.files.readFileSync(f, 'utf8')
  const memoryProbe = createMemoryProbe()
  memoryProbe.start()
  startStallWatch({ calls: deps.drain })
  const windowComes = !launch.startedByServe && (launch.startedBy === 'app' || launch.startedBy === 'keeper')
  const requests: HostRequests = new HostRequests({
    emit: deps.emit,
    trashFlow: (askHost, rpc) => members.archive.asking(askHost, rpc),
    rpc: (method, params, ctx) => deps.drain.track(`request ${method}`, () => router.handle(method, params, ctx)),
    canShow: (): boolean => server.showsHostRequests(),
    sessionName: (sessionId) => members.table.sessionInfo(sessionId)?.name ?? null,
  })
  const usedCredentials = new UsedCredentials()
  const usedCredentialsFile = launch.serveState ? new UsedCredentialsFile(usedCredentialsPath(launch.serveState, os), usedCredentials, os) : null
  usedCredentialsFile?.load()
  let elevated: boolean | null = null
  let logon: HostLogon | null = null
  const elevation = raceTimeout(deps.hostToken.then((t) => {
    elevated = t.elevated
    logon = t.logon
    if (t.elevated) console.error('[agent-host] this host runs with administrator rights (an elevated token, or root): so does every agent it starts')
    if (t.logon === 'network') {
      console.error(
        '[agent-host] this host runs in a network logon (started over ssh), not in the Windows sign-in: Git here cannot use a sign-in saved in Windows Credential Manager',
      )
    }
  }), 3_000, undefined)
  const firstScreen = new FirstScreen(windowComes, elevation, (line) => console.error(line))
  const programsMayStart = Promise.all([deps.pathKnown, firstScreen.over])
  let handover: HostHandover | null = null
  const programs = new AllowedPrograms(deps.store.settings.list<KeptProgram>('allowed_programs', isKeptProgram))
  const programsChanged = () => deps.emit({ type: 'programs_changed' })
  const listed = ({ id, name, created }: KeptProgram) => ({ id, name, created, connected: server.connectedPrograms().has(id) })
  const router: Router = new Router({
    routes: ROUTES,
    local: createRpcHandler(members, deps.adapters, {
      ...deps.services,
      firstScreen,
      programsMayStart,
      serveCredentials: (nonce) => {
        if (!launch.serveState) return null
        usedCredentialsFile?.refresh()
        const settle = (listed: readonly { id: string; verifier?: string; publicKey?: string }[]) => (usedCredentialsFile ? usedCredentialsFile.settle(listed) : usedCredentials.settle(listed, Date.now()))
        return credentialsReport(launch.serveState, readText, usedCredentials, nonce, settle)
      },
      handover: (h) => {
        handover = h
        server.broadcast({ type: 'host_handover', handover: h })
      },
      devTab: (client) => server.openTab(client),
      programs: {
        list: () => programs.all().map(listed),
        allow: (name) => {
          const { program, key } = programs.allow(name)
          programsChanged()
          return { program: listed(program), key }
        },
        revoke: (id) => {
          programs.revoke(id)
          server.closeProgram(id)
          programsChanged()
        },
      },
      requests,
      memoryProbe,
    }),
    machines: () => deps.links.all(),
    order: storeProjectOrder(deps.store),
    linkedViews: deps.services.views,
    reportsChanged: () => deps.emit({ type: 'reports_changed' }),
  })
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
    ...(launch.mayTakeNextPort ? { nextPorts: { around: windowsAround(os) } } : {}),
    ...(serveState
      ? { fullCredentials: () => readCredentialFile(serveState, readText), onFullHello: (c: FullCredential | KeyCredential) => onFullHello(c) }
      : {}),
    programs,
    onProgramsConnected: programsChanged,
    onRpc: router.handle,
    onAsk: (method, params, from, signal): Promise<unknown> => requests.ask(method, params, from, signal),
    rights: METHOD_RIGHTS,
    rightsHost: {
      followsHub: (machineId) => deps.links.followsHub(machineId),
      updateAtRest: () => deps.updateAtRest(),
      changeRefused: (caller, target) => members.tools.changeRefused(caller, target),
      isAssistant: (sessionId) => members.tools.roleOf(sessionId) === 'assistant',
    },
    onShowing: (count) => requests.showingChanged(count),
    knowsSession: (sessionId) => members.table.sessionInfo(sessionId) !== undefined,
    onClientGone: deps.clientGone,
    elevated: () => elevated,
    logon: () => logon,
    handover: () => handover,
    drain: deps.drain,
    callLabel: (method, params) => members.tools.rpcLabel(method, params),
  })
  return {
    router,
    server,
    programsMayStart,
    elevation,
  }
}
