import { APP_VERSION, PROTOCOL_VERSION, type HostActivity, type HostLogon, type HubMailParams, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { testHost, type TestHost } from '../test-host.js'
import { METHOD_RIGHTS, ROUTES, createRpcHandler } from '../rpc.js'
import { HostServer, type HostServerOptions } from '../transport/server.js'
import { Links } from '../machines/machines.test-helpers.js'
import type { MachineDeps } from '../machines/machines.test-helpers.js'
import { linkedReader } from '../sessions/remote/linked-reader.test-helpers.js'
import { Router } from './router.js'
import { DirectTunnel, type ConnectionLine } from './tunnel.js'
import { type FullCredential, type ListedCredential, type CredentialsReport, type CredentialsRead } from '../lifecycle/serve-credentials.js'
import { storeMirror, storeProjectDeletes, storeRegistry, storeSessionMarks } from './stored.js'
import { ScriptedAdapter, scriptedAdapters } from './scripted-agent.test-helpers.js'
import type { UpdateResumeFolder } from '../updates/updates.test-helpers.js'
import { TOKEN, cleanups, folder, lineFor as worldLine, seedSession } from './links-world.test-helpers.js'
import { LinkedHubs } from './linked-hubs.js'
import { hubSelfId } from './self-id.js'
import { mailPeers, mailReverse } from '../mail/mail.test-helpers.js'
import { miniappsReverse } from '../miniapps/miniapps.test-helpers.js'
import { ReverseCallTable } from './reverse-calls.js'
import type { MachineRecord, ReverseCalls } from './link-deps.js'
import { recordStartingHub } from './starting-hub.js'
import { wireHostMail } from '../sessions/host-mail.test-helpers.js'
import type { HostMail } from '../mail/port.js'

export const RELEASE = '0.1.0-beta.200'

type OnRpc = HostServerOptions['onRpc']

export function machineServer(onRpc: OnRpc, o: { port?: number; version?: string } & Partial<HostServerOptions> = {}): HostServer {
  const { version = APP_VERSION, port = 0, ...rest } = o
  return new HostServer({ rights: METHOD_RIGHTS, port, token: TOKEN, onRpc, build: { commit: 'abc1234', protocolVersion: PROTOCOL_VERSION, version }, ...rest })
}

export function withMachine(store: Store, over: Partial<Omit<MachineRecord, 'slot'>> = {}): Store {
  storeRegistry(store).add({ id: 'm1', name: 'Remote box', sshTarget: 'box', remote: { shell: 'posix' }, addedAt: 1, acceptedVersions: null, ...over })
  return store
}

export const QUICK_RETRY = { retryMs: [50, 200], client: { maxBackoffMs: 100 } } satisfies Partial<MachineDeps>

export function linksOf(store: Store, deps: Partial<MachineDeps> & Pick<MachineDeps, 'tunnelFor'>, version = APP_VERSION): Links {
  return new Links({
    hub: { version, protocolVersion: PROTOCOL_VERSION, dev: false },
    broadcast: () => {},
    terminal: () => {},
    mirror: storeMirror(store),
    projectDeletes: storeProjectDeletes(store),
    sessionMarks: storeSessionMarks(store),
    tellPerson: () => {},
    registry: storeRegistry(store),
    ...deps,
  })
}

export function hubSide(store: Store) {
  const adapters = scriptedAdapters()
  const mgr = testHost(store, adapters, (e) => server.broadcast(e))
  let handle: OnRpc = () => Promise.reject(new Error('This hub has no links yet'))
  const server: HostServer = machineServer((...call) => handle(...call))
  const link = async (
    deps: Partial<MachineDeps> & Pick<MachineDeps, 'tunnelFor'>,
    o: { version?: string; heard?: (e: NormalizedEvent) => void; onCall?: (method: string) => void; services?: Parameters<typeof createRpcHandler>[2] } = {},
  ) => {
    const links = linksOf(
      store,
      {
        broadcast: (e) => {
          o.heard?.(e)
          server.broadcast(e)
          mgr.remote.linkedHost.observeLinked(e)
        },
        terminal: (f) => server.pushTerminal(f),
        ...QUICK_RETRY,
        ownerOf: (sessionId) => mgr.remote.linkedHost.remoteAgentParent(sessionId),
        ...deps,
      },
      o.version,
    )
    const router = new Router({ routes: ROUTES, local: createRpcHandler(mgr, adapters, { machines: links, ...o.services }), machines: () => links.all(), reportsChanged: () => server.broadcast({ type: 'reports_changed' }) })
    handle = without(router.handle, [], o.onCall)
    mgr.layout.links.set(links)
    mgr.late.reader.set(linkedReader(() => links.all(), (method, params) => router.handle(method, params)))
    mgr.late.machineList.set(() => links.list())
    mgr.machines.flow.ops.set(links)
    const port = await server.listen()
    let stopped = false
    const stop = async () => {
      if (stopped) return
      stopped = true
      await links.stop()
      await mgr.tenure.disposeAll()
      await server.close()
    }
    cleanups.push(stop)
    return { links, router, port, stop }
  }
  return { store, adapters, mgr, server, link }
}

export function reverseTable(o: { across?: Parameters<typeof mailReverse>[1]; apps?: Parameters<typeof miniappsReverse>[1] }): ReverseCalls {
  const table = new ReverseCallTable()
  if (o.across) mailReverse(table, o.across)
  if (o.apps) miniappsReverse(table, o.apps)
  return table.answer
}

function reportOf(f: () => ListedCredential[] | null | Partial<CredentialsReport>): () => CredentialsReport {
  return () => {
    const r = f()
    return r === null || Array.isArray(r) ? { credentials: r, unreadable: null, usedUnderHubLabels: [], usedIds: (r ?? []).map((c) => c.id) } : { credentials: null, unreadable: null, usedUnderHubLabels: [], usedIds: [], ...r }
  }
}

export async function remoteHost(
  port = 0,
  store = new Store(),
  o: {
    version?: string
    oldest?: string
    activity?: () => HostActivity
    immediate?: boolean
    queueBehind?: boolean
    holdNext?: boolean
    without?: readonly string[]
    onCall?: (method: string) => void
    elevated?: () => boolean | null
    logon?: () => HostLogon | null
    handover?: () => { state: 'waiting' | 'gave_up'; since: number } | null
    beforeListen?: (mgr: TestHost) => Promise<void>
    updateResume?: UpdateResumeFolder
    before1618?: boolean
    credentials?: (nonce?: string) => ListedCredential[] | null | Partial<CredentialsReport>
    full?: () => FullCredential[] | CredentialsRead
    mail?: boolean
  } = {},
) {
  const adapters = scriptedAdapters({ immediate: o.immediate, queueBehind: o.queueBehind, holdNext: o.holdNext })
  const mgr = testHost(store, adapters, (e) => server.broadcast(e), undefined, { worktreeRoot: folder(), ...(o.updateResume && !o.before1618 ? { updateResume: o.updateResume } : {}) })
  const hubs = o.mail
    ? new LinkedHubs({ call: (client, method, params, opts) => server.call(client, method, params, opts), record: (sessionId, hub) => recordStartingHub(store.settings, sessionId, hub), settings: store.settings })
    : null
  const mail = hubs ? withMail(mgr, store) : null
  mail?.across.linkUp(mailPeers({ hostId: hubSelfId(store), selfName: () => 'Remote box', hubs: hubs!, settings: store.settings }))
  const onRpc = without(createRpcHandler(mgr, adapters, { ...(o.activity ? { activity: o.activity } : {}), ...(o.credentials ? { serveCredentials: (nonce?: string) => reportOf(() => o.credentials!(nonce))() } : {}), ...(hubs && mail ? { hubs, mailAcross: mail.across } : {}) }), o.without ?? [], o.onCall)
  const server: HostServer = machineServer(onRpc, {
    port,
    version: o.version ?? RELEASE,
    ...(o.oldest ? { build: { commit: 'abc1234', protocolVersion: PROTOCOL_VERSION, version: o.version ?? RELEASE, oldest: o.oldest } } : {}),
    ...(hubs ? { onClientGone: (client: number) => hubs.gone(client) } : {}),
    ...(o.elevated ? { elevated: o.elevated } : {}),
    ...(o.logon ? { logon: o.logon } : {}),
    ...(o.handover ? { handover: o.handover } : {}),
    ...(o.before1618 ? {} : { updateContinued: () => mgr.tenure.updateContinued() }),
    ...(o.full ? { fullCredentials: o.full, credentialSweepMs: 20 } : {}),
  })
  await o.beforeListen?.(mgr)
  const p = await server.listen()
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await mgr.tenure.disposeAll()
    await server.close()
  }
  cleanups.push(close)
  const release = (sessionId: string) => {
    const claude = adapters.get('claude')
    if (claude instanceof ScriptedAdapter) claude.release(sessionId)
  }
  const holdAnswer = (sessionId: string) => {
    const claude = adapters.get('claude')
    if (!(claude instanceof ScriptedAdapter)) throw new Error('not scripted')
    return claude.holdAnswer(sessionId)
  }
  return { server, onRpc, mgr, adapters, store, port: p, close, release, holdAnswer, mail }
}

export function withMail(mgr: TestHost, store: Store): HostMail {
  const mail = wireHostMail(mgr, store, {
    hostId: hubSelfId(store),
    delivery: {
      schedule: (ms, fn) => {
        const t = setTimeout(fn, ms)
        return () => clearTimeout(t)
      },
    },
  })
  mail.delivery.start()
  cleanups.push(() => mail.delivery.stop())
  return mail
}

export function without(handler: ReturnType<typeof createRpcHandler>, methods: readonly string[], onCall?: (method: string) => void): ReturnType<typeof createRpcHandler> {
  return (method, ...rest) => {
    onCall?.(method)
    if (methods.includes(method)) return Promise.reject(new Error(`Unknown method: ${method}. This Centralu host does not have it; the window may be from another build.`))
    return handler(method, ...rest)
  }
}

export type Hub = Awaited<ReturnType<typeof hubHost>>

export async function hubHost(line: () => ConnectionLine, store = new Store(), add = true, extra: Partial<MachineDeps> = {}, o: { mail?: boolean } = {}) {
  if (add && !storeRegistry(store).list().length) withMachine(store)
  store.settings.setAssistantTool('claude')
  const { mgr, server, adapters, link } = hubSide(store)
  const mail = o.mail ? withMail(mgr, store) : null
  const across = mail?.across
  const reverse: Partial<MachineDeps> = across
    ? {
        hubSelf: () => ({ id: hubSelfId(store), name: 'Hub mac' }),
        reverse: reverseTable({
          across: { fromMachine: (machine: { id: string; name: string }, p: HubMailParams) => across.fromMachine(machine, p), rows: across.rows.bind(across) },
        }),
        hubMail: true,
        onOfferAnswered: () => across.changed(),
      }
    : {}
  const { links, port } = await link({ tunnelFor: () => new DirectTunnel(line), ...reverse, ...extra }, { version: RELEASE })
  across?.linkUp(mailPeers({ hostId: hubSelfId(store), selfName: () => 'Hub mac', machines: links, parentOf: (id) => mgr.remote.linkedHost.remoteAgentParent(id) }))
  links.start()
  return { server, mgr, links, store, port, mail, adapters }
}

export async function ui(port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  const frames: Record<string, any>[] = []
  const pending = new Map<string, (f: any) => void>()
  let n = 0
  await new Promise<void>((resolve) => {
    ws.onopen = () => ws.send(JSON.stringify({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION }))
    ws.onmessage = (m) => {
      const f = JSON.parse(String(m.data))
      frames.push(f)
      if (f.kind === 'hello_ok') resolve()
      if (f.kind === 'res') pending.get(f.id)?.(f)
    }
  })
  cleanups.push(() => ws.close())
  const call = (method: string, params: unknown = {}) =>
    new Promise<any>((resolve, reject) => {
      const id = String(++n)
      const failure = (error: any): Error => Object.assign(new Error(error.message), error)
      pending.set(id, (f) => (f.ok ? resolve(f.result) : reject(failure(f.error))))
      ws.send(JSON.stringify({ kind: 'rpc', id, method, params }))
    })
  const events = () => frames.filter((f) => f.kind === 'event').map((f) => f.event as NormalizedEvent & Record<string, any>)
  return { call, frames, events, close: () => ws.close() }
}

export const lineFor = (port: number, over: Partial<ConnectionLine> = {}) => worldLine(port, { version: RELEASE, ...over })

export const status = (hub: Hub) => hub.links.list()[0]!.status

export function seeded(sessions: [id: string, kind: SessionInfo['kind'], inProject: boolean][]): { store: Store; projectId: string } {
  const store = new Store()
  const projectId = 'p-remote'
  store.projects.addProject({ id: projectId, path: folder(), name: 'remote-project', trusted: true })
  for (const [id, kind, inProject] of sessions) seedSession(store, inProject ? projectId : null, id, kind)
  return { store, projectId }
}
