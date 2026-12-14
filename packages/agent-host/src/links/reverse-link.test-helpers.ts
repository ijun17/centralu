import { APP_VERSION, PROTOCOL_VERSION, type HubMailParams, type LinkedAppNoticeParams, type LinkedApproveParams, type SessionInfo } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { testHost, type TestHost } from '../test-host.js'
import { METHOD_RIGHTS, ROUTES, createRpcHandler } from '../rpc.js'
import { HostServer } from '../transport/server.js'
import { Links } from '../machines/machines.test-helpers.js'
import type { MachineDeps } from '../machines/machines.test-helpers.js'
import { LinkedHubs } from './linked-hubs.js'
import { linkedReader } from '../sessions/remote/linked-reader.test-helpers.js'
import { ReverseCallTable } from './reverse-calls.js'
import type { ReverseCalls } from './link-deps.js'
import { appsReverse, appsBackNotice, appsBackOn, appsPeers, hubAppCalls, linkedApprovals, linkedNotices, machineAppCalls } from '../apps/apps.test-helpers.js'
import { mailReverse, mailPeers, MailPerson, personSessions, MAIL_SWITCH } from '../mail/mail.test-helpers.js'
import { Router } from './router.js'
import { DirectTunnel } from './tunnel.js'
import { hubSelfId } from './self-id.js'
import { storeMirror, storeProjectDeletes, storeRegistry, storeSessionMarks } from './stored.js'
import { ScriptedAdapter, scriptedAdapters } from './scripted-agent.test-helpers.js'
import { TOKEN, cleanups, folder, lineFor, seedSession } from './links-world.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { fixtureGit, namedFolder } from '../temp-dir.test-helpers.js'
import type { HostMail } from '../mail/port.js'
import { wireHostMail } from '../sessions/host-mail.test-helpers.js'
import { recordStartingHub, startedFromHubKey } from './starting-hub.js'
import { memoryUpdateFolder } from '../updates/updates.test-helpers.js'
import { hostApps } from '../apps/apps-across.test-helpers.js'

export function sid(name: string): string {
  return `${Buffer.from(name).toString('hex').padEnd(8, '0').slice(0, 8)}-0000-4000-8000-000000000000`
}
export const W1 = sid('w1')
export const W2 = sid('w2')
export const W3 = sid('w3')
export const C1 = sid('c1')
export const C2 = sid('c2')
export const X1 = sid('x1')
export const H1 = sid('h1')

export function remoteChild(name: string, callerId = H1): object {
  return { sessionId: `m1.${sid(name)}`, callerId, machineId: 'm1', machine: 'Remote box', name, tool: 'claude', project: 'remote-project', startedAt: 1 }
}

const LIVE = { schedule: (ms: number, fn: () => void) => {
  const t = setTimeout(fn, ms)
  return () => clearTimeout(t)
} }
function delivering(mail: HostMail, live: boolean): HostMail {
  if (live) {
    mail.delivery.start()
    cleanups.push(() => mail.delivery.stop())
  }
  return mail
}

function personOf(mgr: TestHost, mail: HostMail): MailPerson {
  return new MailPerson(mail.mailbox, mail.records, {
    session: personSessions((id) => {
      const s = mgr.table.sessionInfo(id)
      return s ? { name: s.name, state: s.state } : undefined
    }, mail),
    across: mail.across,
  })
}

function projectFolder(name: string, origin?: string): string {
  const dir = namedFolder(folder(), name)
  if (!origin) return dir
  fixtureGit(dir, ['init', '-q'])
  fixtureGit(dir, ['commit', '-q', '--allow-empty', '-m', 'first'])
  fixtureGit(dir, ['remote', 'add', 'origin', origin])
  return dir
}

export async function machineHost(
  o: { sessions?: readonly string[]; elsewhere?: readonly string[]; mailTimeoutMs?: number; fromHub?: readonly string[]; mail?: boolean | 'delivered'; origin?: string; apps?: true | 'before'; claude?: () => AgentAdapter } = {},
) {
  const store = new Store()
  const own = projectFolder('remote-project', o.origin)
  store.projects.addProject({ id: 'p-remote', path: own, name: 'remote-project', trusted: true })
  const worktreeRoot = folder()
  for (const name of o.sessions ?? ['w1']) seedSession(store, 'p-remote', sid(name), 'worker', `ext-${name}`, { name })
  if (o.elsewhere?.length) store.projects.addProject({ id: 'p-else', path: projectFolder('else-project'), name: 'else-project', trusted: true })
  for (const name of o.elsewhere ?? []) seedSession(store, 'p-else', sid(name), 'worker', `ext-${name}`, { name })
  for (const name of o.fromHub ?? []) store.settings.setAppSetting(startedFromHubKey(sid(name)), 'true')
  const id = hubSelfId(store)
  const updateResume = memoryUpdateFolder()
  const boot = () => {
    const adapters = scriptedAdapters()
    if (o.claude) adapters.set('claude', o.claude())
    const mgr = testHost(store, adapters, (e) => server.broadcast(e), undefined, { updateResume, worktreeRoot })
    if (o.origin) mgr.projects.creation.clonePlace = async (_git, into) => void fixtureGit(worktreeRoot, ['clone', '-q', '--', own, into])
    const hubs = new LinkedHubs({
      call: (client, method, params, opts) => server.call(client, method, params, opts),
      record: (sessionId, hub) => recordStartingHub(store.settings, sessionId, hub),
      settings: store.settings,
      ...(o.mailTimeoutMs ? { mailTimeoutMs: o.mailTimeoutMs } : {}),
    })
    const mail: HostMail | null = o.mail ? delivering(wireHostMail(mgr, store, { hostId: id, ...(o.mail === 'delivered' ? { delivery: LIVE } : {}) }), o.mail === 'delivered') : null
    mail?.across.linkUp(mailPeers({ hostId: id, selfName: () => 'Remote box', hubs, settings: store.settings }))
    const apps = o.apps ? hostApps(store, mgr) : null
    apps?.linked.peers.set(appsPeers({ hubs, settings: store.settings }))
    if (apps && mail) apps.linked.tell.set(appsBackNotice(mail.mailbox, id))
    if (apps && mail) mail.across.refusedAway.set((host, sessionId, to) => apps.linked.mailedAway(host, sessionId, to))
    if (apps) appsBackOn(apps.linked, { hubs })
    if (apps) mgr.apps.linkedNotices.set(linkedNotices({ hubs }))
    if (apps) mgr.apps.linkedApprovals.set(linkedApprovals({ hubs }))
    const appsAcross =
      apps && o.apps === true ? { appsAcross: { calls: machineAppCalls(apps.rt, { projectName: apps.projectName }), notice: (hub: { id: string }, p: LinkedAppNoticeParams) => mgr.apps.linkedNoticeIn(hub.id, p) } } : {}
    const handler = createRpcHandler(mgr, adapters, { hubs, ...(mail ? { mailAcross: mail.across, mailPerson: personOf(mgr, mail) } : {}), ...appsAcross })
    return { adapters, mgr, hubs, mail, apps, handler }
  }
  let host = boot()
  let held: Promise<void> | undefined
  const heldMethods = new Map<string, Promise<void>>()
  const serve = (port: number) =>
    new HostServer({
      rights: METHOD_RIGHTS,
      port,
      token: TOKEN,
      onRpc: (method, ...rest) => {
        const wait = method === 'host.hubOffer' ? held : heldMethods.get(method)
        return wait ? wait.then(() => host.handler(method, ...rest)) : host.handler(method, ...rest)
      },
      onClientGone: (client) => host.hubs.gone(client),
      build: { commit: 'abc1234', protocolVersion: PROTOCOL_VERSION, version: APP_VERSION },
    })
  let server: HostServer = serve(0)
  const port = await server.listen()
  await host.mgr.projects.registry.setProjectTrusted('p-remote', true)
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await host.mgr.tenure.disposeAll()
    await server.close()
  }
  cleanups.push(close)
  const holdOffer = (until: Promise<void>) => void (held = until)
  const holdMethod = (method: string, until: Promise<void>) => void heldMethods.set(method, until)
  const bounce = async (until?: Promise<void>, away?: () => Promise<void>) => {
    await server.close()
    await away?.()
    held = until
    server = serve(port)
    await server.listen()
  }
  const swapForUpdate = async () => {
    host.mgr.tenure.stopForUpdate()
    await host.mgr.tenure.disposeAll()
    host.mail?.delivery.stop()
    await server.close()
    host = boot()
    server = serve(port)
    await server.listen()
  }
  const agent = (tool: 'claude' | 'codex' = 'claude') => host.adapters.get(tool) as ScriptedAdapter
  return {
    store,
    get mgr() { return host.mgr },
    get server() { return server },
    get hubs() { return host.hubs },
    port,
    close,
    get mail() { return host.mail },
    id,
    get apps() { return host.apps },
    bounce,
    holdOffer,
    holdMethod,
    swapForUpdate,
    agent,
  }
}

export async function hubHost(
  machinePort: number,
  o: { name?: string; reverse?: boolean; project?: string; preset?: SessionInfo['permissionPreset']; mail?: true | 'before' | 'delivered'; children?: readonly object[]; origin?: string; apps?: true; deps?: Partial<MachineDeps>; store?: Store; second?: number } = {},
) {
  const store = o.store ?? new Store()
  const projectName = o.project ?? 'hub-project'
  if (!o.store) {
    store.projects.addProject({ id: 'p-hub', path: projectFolder(projectName, o.origin), name: projectName, trusted: true })
    seedSession(store, 'p-hub', H1, 'worker', 'ext-h1', { name: 'h1', permissionPreset: o.preset ?? 'ask' })
  }
  if (o.children) store.settings.setRemoteAgents(o.children)
  const adapters = scriptedAdapters()
  const mgr = testHost(store, adapters, (e) => server.broadcast(e))
  const name = o.name ?? 'Hub mac'
  const mail: HostMail | null = o.mail ? delivering(wireHostMail(mgr, store, { hostId: hubSelfId(store), ...(o.mail === 'delivered' ? { delivery: LIVE } : {}) }), o.mail === 'delivered') : null
  const heard: HubMailParams[] = []
  const across = mail && o.mail !== 'before' ? mail.across : null
  const apps = o.apps ? hostApps(store, mgr) : null
  const registry = storeRegistry(store)
  if (!o.store) registry.add({ id: 'm1', name: 'Remote box', sshTarget: 'box', remote: { shell: 'posix' }, addedAt: 1, acceptedVersions: null })
  if (!o.store && o.second !== undefined) registry.add({ id: 'm2', name: 'Second box', sshTarget: 'box2', remote: { shell: 'posix' }, addedAt: 2, acceptedVersions: null })
  const reverse: Partial<MachineDeps> =
    o.reverse === false
      ? {}
      : {
          hubSelf: () => ({ id: hubSelfId(store), name }),
          reverse: reverseTable({
            ...(across
              ? {
                  across: {
                    fromMachine: (machine: { id: string; name: string }, p: HubMailParams) => (heard.push(p), across.fromMachine(machine, p)),
                    rows: across.rows.bind(across),
                  },
                }
              : {}),
            ...(apps
              ? {
                  apps: {
                    calls: hubAppCalls(apps.rt, {
                      selfName: () => name,
                      parentProject: (id) => {
                        const parent = mgr.remote.linkedHost.remoteAgentParent(id)
                        return parent ? (mgr.table.sessionInfo(parent)?.projectId ?? null) : null
                      },
                      projectName: apps.projectName,
                    }),
                    notice: (machine: { id: string }, p: LinkedAppNoticeParams) => mgr.apps.linkedNoticeIn(machine.id, p),
                    approve: (machine: { id: string; name: string }, p: LinkedApproveParams, signal: AbortSignal) => mgr.apps.linkedApproveIn(machine, p, signal),
                  },
                }
              : {}),
          }),
          ...(across ? { hubMail: true } : {}),
          ...(apps ? { hubApps: true } : {}),
          ...(apps
            ? { onOfferAnswered: appsBackOn(apps.linked, across ? { answered: () => across.changed() } : {}) }
            : across
              ? { onOfferAnswered: () => across.changed() }
              : {}),
        }
  const links = new Links({
    mailSwitch: MAIL_SWITCH,
    hub: { version: APP_VERSION, protocolVersion: PROTOCOL_VERSION, dev: false },
    broadcast: (e) => {
      server.broadcast(e)
      mgr.remote.linkedHost.observeLinked(e)
    },
    terminal: (f) => server.pushTerminal(f),
    mirror: storeMirror(store),
    registry,
    projectDeletes: storeProjectDeletes(store),
    sessionMarks: storeSessionMarks(store),
    tellPerson: () => {},
    tunnelFor: (record) => new DirectTunnel(() => lineFor(record.id === 'm2' && o.second !== undefined ? o.second : machinePort)),
    retryMs: [50, 200],
    client: { maxBackoffMs: 100 },
    ...(o.origin ? { ownerOf: (sessionId: string) => mgr.remote.linkedHost.remoteAgentParent(sessionId) } : {}),
    ...reverse,
    ...o.deps,
  })
  const router = new Router({ routes: ROUTES, local: createRpcHandler(mgr, adapters, { machines: links, ...(mail ? { mailPerson: personOf(mgr, mail) } : {}) }), machines: () => links.all() })
  apps?.linked.peers.set(appsPeers({ machines: links }))
  if (apps && mail) apps.linked.tell.set(appsBackNotice(mail.mailbox, hubSelfId(store)))
  if (apps) mgr.apps.linkedNotices.set(linkedNotices({ machines: links }))
  if (apps) mgr.apps.linkedApprovals.set(linkedApprovals({ machines: links }))
  across?.linkUp(mailPeers({ hostId: hubSelfId(store), selfName: () => name, machines: links, parentOf: (id) => mgr.remote.linkedHost.remoteAgentParent(id) }))
  mgr.layout.links.set(links)
  mgr.late.reader.set(linkedReader(() => links.all(), (method, params) => router.handle(method, params)))
  const server: HostServer = new HostServer({ rights: METHOD_RIGHTS, port: 0, token: TOKEN, onRpc: router.handle })
  await server.listen()
  links.start()
  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    await links.stop()
    await mgr.tenure.disposeAll()
    await server.close()
  }
  cleanups.push(stop)
  const card = () => mgr.table.listSessions().find((s) => s.id === H1)?.pendingApproval
  const answer = async (decision: 'allow' | 'deny') => {
    await eventually(() => !!card())
    const c = card()!
    mgr.inputs.respondApproval(H1, c.requestId, decision)
    await eventually(() => card()?.requestId !== c.requestId)
    return c
  }
  const machine = () => links.list()[0]!
  const finish = (sessionId: string, text: string) => {
    for (const a of adapters.values()) if (a instanceof ScriptedAdapter && a.tool === mgr.table.listSessions().find((s) => s.id === sessionId)?.tool) a.finish(sessionId, text)
  }
  return { store, mgr, links, router, server, card, answer, finish, machine, stop, name, id: hubSelfId(store), projectName, mail, heard, apps }
}

export async function rig(o: { sessions?: readonly string[]; preset?: SessionInfo['permissionPreset'] } = {}) {
  const machine = await machineHost({ sessions: o.sessions, mail: 'delivered' })
  const hub = await hubHost(machine.port, { preset: o.preset, mail: 'delivered' })
  await eventually(() => hub.machine().status === 'connected')
  await eventually(() => machine.hubs.mailHubs().length > 0)
  return { machine, hub }
}

export function reverseTable(o: { across?: Parameters<typeof mailReverse>[1]; apps?: Parameters<typeof appsReverse>[1] }): ReverseCalls {
  const table = new ReverseCallTable()
  if (o.across) mailReverse(table, o.across)
  if (o.apps) appsReverse(table, o.apps)
  return table.answer
}
