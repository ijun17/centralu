import { PROTOCOL_VERSION, type HostActivity, type HostLogon, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { testHost, type TestHost } from '../test-host.js'
import { METHOD_RIGHTS, ROUTES, createRpcHandler } from '../rpc.js'
import { HostServer } from '../transport/server.js'
import { Links } from '../machines/machines.test-helpers.js'
import type { MachineDeps } from '../machines/machines.test-helpers.js'
import { linkedReader } from '../sessions/remote/linked-reader.test-helpers.js'
import { Router } from './router.js'
import { DirectTunnel, type ConnectionLine } from './tunnel.js'
import { type FullCredential, type ListedCredential, type CredentialsReport, type CredentialsRead } from '../lifecycle/serve-credentials.js'
import { storeMirror, storeRegistry } from './stored.js'
import { ScriptedAdapter, scriptedAdapters } from './scripted-agent.test-helpers.js'
import type { UpdateResumeFolder } from '../updates/updates.test-helpers.js'
import { TOKEN, cleanups, folder, lineFor as worldLine, nothingOwed, seedSession } from './links-world.test-helpers.js'
import { LinkedHubs } from './linked-hubs.js'
import { hubSelfId } from './self-id.js'
import { mailPeers, MAIL_SWITCH } from '../mail/mail.test-helpers.js'
import { reverseTable } from './reverse-link.test-helpers.js'
import { recordStartingHub } from './starting-hub.js'
import { wireHostMail } from '../sessions/host-mail.test-helpers.js'
import type { HostMail } from '../mail/port.js'
import type { HubMailParams } from '@cc/protocol'

export const RELEASE = '0.1.0-beta.90'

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
  const server: HostServer = new HostServer({ rights: METHOD_RIGHTS,
    port,
    token: TOKEN,
    onRpc: without(createRpcHandler(mgr, adapters, { ...(o.activity ? { activity: o.activity } : {}), ...(o.credentials ? { serveCredentials: (nonce?: string) => reportOf(() => o.credentials!(nonce))() } : {}), ...(hubs && mail ? { hubs, mailAcross: mail.across } : {}) }), o.without ?? [], o.onCall),
    ...(hubs ? { onClientGone: (client: number) => hubs.gone(client) } : {}),
    build: { commit: 'abc1234', protocolVersion: PROTOCOL_VERSION, version: o.version ?? RELEASE },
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
  return { server, mgr, store, port: p, close, release, holdAnswer, mail }
}

function withMail(mgr: TestHost, store: Store): HostMail {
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
    const adapters = scriptedAdapters()
  const mgr = testHost(store, adapters, (e) => server.broadcast(e))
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
  const registry = storeRegistry(store)
  if (add && !registry.list().length) registry.add({ id: 'm1', name: 'Remote box', sshTarget: 'box', remote: { shell: 'posix' }, addedAt: 1, acceptedVersions: null })
  const links = new Links({
    mailSwitch: MAIL_SWITCH,
    hub: { version: RELEASE, protocolVersion: PROTOCOL_VERSION, dev: false },
    broadcast: (e) => {
      server.broadcast(e)
      mgr.remote.linkedHost.observeLinked(e)
    },
    terminal: (f) => server.pushTerminal(f),
    mirror: storeMirror(store),
    ...nothingOwed(),
    registry,
    tunnelFor: () => new DirectTunnel(line),
    retryMs: [50, 200],
    client: { maxBackoffMs: 100 },
    ownerOf: (sessionId) => mgr.remote.linkedHost.remoteAgentParent(sessionId),
    ...reverse,
    ...extra,
  })
  across?.linkUp(mailPeers({ hostId: hubSelfId(store), selfName: () => 'Hub mac', machines: links, parentOf: (id) => mgr.remote.linkedHost.remoteAgentParent(id) }))
  mgr.layout.links.set(links)
  mgr.late.reader.set(linkedReader(() => links.all(), (method, params) => router.handle(method, params)))
  mgr.late.machineList.set(() => links.list())
  mgr.machines.flow.ops.set(links)
  const router = new Router({ routes: ROUTES, local: createRpcHandler(mgr, adapters, { machines: links }), machines: () => links.all() })
  const server: HostServer = new HostServer({ rights: METHOD_RIGHTS, port: 0, token: TOKEN, onRpc: router.handle })
  const port = await server.listen()
  links.start()
  cleanups.push(async () => {
    await links.stop()
    await mgr.tenure.disposeAll()
    await server.close()
  })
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
  return { call, frames, events }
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
