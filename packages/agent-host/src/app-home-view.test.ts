import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PROTOCOL_VERSION, type AppRun, type ToolName } from '@cc/protocol'
import { WebSocket } from 'ws'
import type { AgentAdapter } from './adapters/contract.js'
import { storeRunLedger } from './app-run-ledger.js'
import { runtimeViewSource } from './app-view-source.js'
import { ExternalApps, type RuntimeTiming } from './apps/external/runtime.js'
import { PROJECT_APPS, plantApp, until } from './apps/external/test-helpers.js'
import { Store } from './dev-services/store.js'
import { METHOD_RIGHTS, createRpcHandler } from './rpc.js'
import { HostSessionManager } from './host-session-manager.js'
import { HostServer } from './transport/server.js'
import { OriginPorts } from './views/origin-ports.js'
import { ViewHost } from './views/view-host.js'
import { alive } from './process.test-helpers.js'

/**
 * The fixed view (M4 B-2) — knocks on the real `apps.openView` / `apps.closeView` RPC door.
 *
 * The app comes up as a real child process, in the runtime fixture's `view` mode. Judgment is
 * based not on what the host says but on what the app actually experienced (the fixture's own
 * log: how many times was home called), the run record (who called which tool), and the view
 * document (is the HTML the proxy serves actually from that app's process).
 */

const FIXTURE = fileURLToPath(new URL('./apps/external/test-fixtures/app.mjs', import.meta.url))
const SECRET = 'app-home-view-test-secret-0123456789abcdef'
const HOST_ORIGIN = 'http://127.0.0.1:5174'

let fixture = ''
let projRoot = ''
let appLogs = ''
let trusted = true
let rt: ExternalApps
let views: ViewHost
let server: HostServer
let store: Store
let rpc: ReturnType<typeof createRpcHandler>

const plant = (id: string, over: Record<string, unknown> = {}) =>
  plantApp(join(projRoot, ...PROJECT_APPS), id, {
    server: { command: process.execPath, args: [FIXTURE, '--mode', 'view', '--log', join(appLogs, `${id}.jsonl`)] },
    ...over,
  })

/** What the app actually experienced — counts how many times `home` was called, from the app's own log */
const homeCalls = (id: string) => {
  const f = join(appLogs, `${id}.jsonl`)
  if (!existsSync(f)) return 0
  return readFileSync(f, 'utf8').split('\n').filter((l) => l.includes('"t":"home"')).length
}


async function start(timing: Partial<RuntimeTiming> = {}, leaseGraceMs?: number) {
  store = new Store()
  rt = new ExternalApps({
    projects: () => [{ id: 'p1', path: projRoot, trusted }],
    dataRoot: join(fixture, 'data'),
    reservedIds: [],
    runs: storeRunLedger(store),
    timing: { idleMs: 60_000, graceMs: 1_000, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000, ...timing },
  })
  rt.refresh()
  let port: number | null = null
  views = new ViewHost({
    secret: SECRET,
    allowedOrigins: [HOST_ORIGIN],
    source: runtimeViewSource(rt),
    ports: new OriginPorts({ load: () => null, save: () => {} }, { log: () => {} }),
    hostPort: () => port,
    log: () => {},
    ...(leaseGraceMs === undefined ? {} : { leaseGraceMs }),
  })
  const adapters = new Map<ToolName, AgentAdapter>()
  rpc = createRpcHandler(new HostSessionManager(store, adapters, () => {}), adapters, { externalApps: rt, views })
  // Wired as main.ts wires it: a window's connection ending lets go of the views it leased (#392)
  server = new HostServer({
    rights: METHOD_RIGHTS,
    port: 0,
    token: 'tok',
    onRpc: rpc,
    onClientGone: (client) => views.holderGone(client),
    http: { secret: SECRET, routes: views.routes },
  })
  port = await server.listen()
  return port
}

/** A window: a real WebSocket that said hello, making calls the way the web platform does */
async function window(port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  const answers = new Map<string, (f: { ok: boolean; result?: unknown; error?: { message: string } }) => void>()
  ws.on('message', (d) => {
    const f = JSON.parse(String(d)) as { kind: string; id?: string; ok: boolean }
    if (f.kind === 'res' && f.id) answers.get(f.id)?.(f as never)
  })
  await new Promise<void>((r) => ws.on('open', () => r()))
  ws.send(JSON.stringify({ kind: 'hello', token: 'tok', protocolVersion: PROTOCOL_VERSION }))
  let n = 0
  const call = <T,>(method: string, params: unknown) =>
    new Promise<T>((resolve, reject) => {
      const id = `w${++n}`
      answers.set(id, (f) => (f.ok ? resolve(f.result as T) : reject(new Error(f.error?.message))))
      ws.send(JSON.stringify({ kind: 'rpc', id, method, params }))
    })
  const gone = () => new Promise<void>((r) => (ws.readyState === WebSocket.CLOSED ? r() : ws.on('close', () => r())))
  return { ws, call, gone }
}

const openView = (appId: string) =>
  rpc('apps.openView', { appId, projectId: 'p1' }) as Promise<{
    instanceId: string
    tool: string
    resourceUri: string
    toolInput: Record<string, unknown>
    toolResult: { content: unknown[]; structuredContent?: Record<string, unknown>; isError?: boolean; _meta?: Record<string, number> }
    runId: string
  }>

const runs = async (appId: string) => (await rpc('apps.runs', { appId, projectId: 'p1' })) as AppRun[]

const statusOf = (appId: string) => rt.list().find((a) => a.appId === appId)?.status

/**
 * Waits until an app no view holds has been stopped as idle (#845): what proves a held app's idle wait, had it
 * started, has run out too. Its own wait starts here, after the held app's would have, and both are `idleMs`, which
 * Node's timers run in the order they were set; a stop marks the app stopped at once. A fixed sleep proved nothing
 * on a loaded machine, where it could end before a late idle timer fired.
 */
async function idlePassed(appId = 'control') {
  const v = await openView(appId)
  await rpc('apps.closeView', { instanceId: v.instanceId })
  await until(() => statusOf(appId), (s) => s === 'stopped', 8000)
}

function get(url: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const u = new URL(url)
    const req = request({ host: u.hostname, port: u.port, path: u.pathname + u.search }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

beforeEach(() => {
  fixture = realpathSync(mkdtempSync(join(tmpdir(), 'cc-app-home-')))
  projRoot = join(fixture, 'proj')
  appLogs = join(fixture, 'fixture-logs')
  for (const d of [join(fixture, 'data'), projRoot, appLogs]) mkdirSync(d)
  trusted = true
})

afterEach(async () => {
  await views?.dispose()
  await rt?.dispose()
  await server?.close()
  store?.close()
  rmSync(fixture, { recursive: true, force: true })
})

describe('apps.openView', () => {
  it('calls home once with the view as caller, and opens the view that tool declares — the answer has everything AppFrame needs', async () => {
    plant('slider', { home: 'home' })
    await start()

    const v = await openView('slider')
    expect(v).toMatchObject({ tool: 'home', resourceUri: 'ui://fixture/main', toolInput: {}, toolResult: { structuredContent: { interval: 5 } } })
    expect(v.instanceId).toMatch(/^[A-Za-z0-9_-]{16,}$/)
    expect(homeCalls('slider')).toBe(1)

    // The record shows "the view called home" — even though a person clicked it, the caller is the
    // view (the plan's "there is one calling path")
    expect((await runs('slider')).map((r) => [r.tool, r.callerKind, r.status, r.id])).toEqual([['home', 'view', 'ok', v.runId]])

    // The instance's view is the document that app's process actually served
    const frame = (await rpc('apps.viewFrame', { appId: 'slider', projectId: 'p1', instanceId: v.instanceId, hostOrigin: HOST_ORIGIN })) as { url: string }
    const page = await get(frame.url)
    expect(page.status).toBe(200)
    expect(page.body).toContain(`view from app process ${v.toolResult._meta?.['fixture/served-by']}`)
  })

  it('a client open key shares concurrent requests and reclaims the same instance without calling home twice', async () => {
    plant('slider', { home: 'home' })
    await start()
    const params = { appId: 'slider', projectId: 'p1', lease: true, openKey: 'aabbccdd-1234-4567-8123-aabbccddeeff' }
    const [first, repeated] = await Promise.all([rpc('apps.openView', params, { client: 1 }), rpc('apps.openView', params, { client: 1 })])
    expect(repeated).toEqual(first)
    expect(homeCalls('slider')).toBe(1)
    views.holderGone(1)
    expect(await rpc('apps.recoverView', params, { client: 2 })).toEqual(first)
    expect(homeCalls('slider')).toBe(1)
    expect(views.list()).toHaveLength(1)
  })

  it('recovery without an original reservation never runs a home tool', async () => {
    plant('slider', { home: 'home' })
    await start()
    await expect(rpc('apps.recoverView', { appId: 'slider', projectId: 'p1', openKey: 'aabbccdd-1234-4567-8123-aabbccddeeff' }))
      .rejects.toThrow('may or may not')
    expect(homeCalls('slider')).toBe(0)
    expect(views.list()).toHaveLength(0)
  })

  it('a home that declares no view, a missing home, and a view that is not a ui:// are rejected without even being called, and leave no instance', async () => {
    plant('plain', { home: 'no_screen' })
    plant('nohome')
    plant('missing', { home: 'nope' })
    plant('outside', { home: 'bad_home' })
    await start()
    const opened = vi.spyOn(views, 'open')

    await expect(openView('plain')).rejects.toThrow('This app has no screen: its home tool "no_screen" declares no _meta.ui.resourceUri')
    await expect(openView('nohome')).rejects.toThrow('This app has no screen: its manifest names no home tool')
    await expect(openView('missing')).rejects.toThrow('This app has no screen: its home tool "nope" is not in its tool list')
    await expect(openView('outside')).rejects.toThrow(/must be a ui:\/\/ URI \(got "https:\/\/evil\.test\/view"\)/)

    expect(opened).not.toHaveBeenCalled()
    // Never called — no record either
    for (const id of ['plain', 'missing', 'outside']) expect(await runs(id)).toEqual([])
  })

  it('a home open only to the agent cannot be called with the view as caller — the rejection is recorded and there is no instance', async () => {
    plant('agenthome', { home: 'agent_home' })
    await start()
    const opened = vi.spyOn(views, 'open')

    await expect(openView('agenthome')).rejects.toThrow(/visibility/)
    expect(opened).not.toHaveBeenCalled()
    expect((await runs('agenthome')).map((r) => [r.tool, r.callerKind, r.status])).toEqual([['agent_home', 'view', 'rejected']])
  })

  it('an app from an untrusted project is neither started nor opened', async () => {
    trusted = false
    plant('slider', { home: 'home' })
    await start()
    const opened = vi.spyOn(views, 'open')

    await expect(openView('slider')).rejects.toThrow(/project is not trusted/)
    expect(opened).not.toHaveBeenCalled()
    expect(homeCalls('slider')).toBe(0)
  })

  it("opens the view even when the app answers with a failure — rendering that failure is also the view's job", async () => {
    plant('grumpy', { home: 'failing_home' })
    await start()
    const v = await openView('grumpy')
    expect(v.toolResult).toMatchObject({ isError: true, content: [{ type: 'text', text: 'the slider is not ready' }] })
    expect((await runs('grumpy'))[0]).toMatchObject({ tool: 'failing_home', callerKind: 'view', status: 'error' })
  })
})

describe('apps.closeView', () => {
  it('an open view holds the app open, and closing it releases the app so the idle shutdown runs again — closing twice is the same', async () => {
    plant('slider', { home: 'home' })
    plant('control', { home: 'home' })
    await start({ idleMs: 250 })
    const v = await openView('slider')
    const pid = v.toolResult._meta!['fixture/served-by']!
    await idlePassed()
    expect(statusOf('slider')).toBe('running')
    expect(alive(pid)).toBe(true)

    await expect(rpc('apps.closeView', { instanceId: v.instanceId })).resolves.toEqual({ ok: true })
    await until(() => alive(pid), (a) => a === false, 3000)
    expect(rt.list().find((a) => a.appId === 'slider')?.status).toBe('stopped')
    // A closed instance's address no longer opens
    await expect(rpc('apps.viewFrame', { appId: 'slider', projectId: 'p1', instanceId: v.instanceId, hostOrigin: HOST_ORIGIN })).rejects.toThrow(/not open/)
    await expect(rpc('apps.closeView', { instanceId: v.instanceId })).resolves.toEqual({ ok: true })
  })
})

describe('apps.viewDocument (a hub asking for a view it serves, #82)', () => {
  it('answers an open instance with its app, its origin method and the document the app process served — and a closed one not at all', async () => {
    plant('slider', { home: 'home' })
    await start()
    const v = await openView('slider')
    const d = (await rpc('apps.viewDocument', { instanceId: v.instanceId })) as {
      appId: string
      projectId: string | null
      uri: string
      origin: string
      resource: { contents: { text?: string }[] }
    }
    expect(d).toMatchObject({ appId: 'slider', projectId: 'p1', uri: 'ui://fixture/main', origin: 'opaque' })
    // The app's own answer, as is: the hub reads the view out of it and applies its own rules
    expect(d.resource.contents[0]?.text).toContain(`view from app process ${v.toolResult._meta?.['fixture/served-by']}`)

    await rpc('apps.closeView', { instanceId: v.instanceId })
    await expect(rpc('apps.viewDocument', { instanceId: v.instanceId })).rejects.toThrow(/not open/)
    // An id of the shape a hub shows its window is never one of this host's own
    await expect(rpc('apps.viewDocument', { instanceId: `m1.${v.instanceId}` })).rejects.toThrow(/not open/)
  })
})

describe('a pinned view leased to the window (#392)', () => {
  type Opened = { instanceId: string; toolResult: { _meta?: Record<string, number> } }

  it('a window that reloads lets go of its views: once the grace passes the app is no longer held and stops as idle', async () => {
    plant('slider', { home: 'home' })
    plant('control', { home: 'home' })
    const port = await start({ idleMs: 250 }, 300)
    const before = await window(port)
    const v = await before.call<Opened>('apps.openView', { appId: 'slider', projectId: 'p1', lease: true })
    const pid = v.toolResult._meta!['fixture/served-by']!
    await idlePassed()
    expect(statusOf('slider')).toBe('running')
    expect(alive(pid)).toBe(true)

    // A reload: the page's socket closes, and the new page opens a socket of its own and none of the old views
    before.ws.close()
    await before.gone()
    const after = await window(port)
    await until(() => alive(pid), (a) => a === false, 8000)
    expect(views.describe(v.instanceId)).toBeNull()
    expect(await after.call<{ missing: string[] }>('apps.holdViews', { instanceIds: [v.instanceId] })).toEqual({ missing: [v.instanceId] })
    after.ws.close()
  })

  it('a window that reconnects and claims its view keeps it, and the app stays up', async () => {
    plant('slider', { home: 'home' })
    plant('control', { home: 'home' })
    const port = await start({ idleMs: 250 }, 300)
    const first = await window(port)
    const v = await first.call<Opened>('apps.openView', { appId: 'slider', projectId: 'p1', lease: true })
    const pid = v.toolResult._meta!['fixture/served-by']!
    // A view the window that comes back does not claim: its close, and its app's idle stop after it, mark the time
    const unclaimed = await first.call<Opened>('apps.openView', { appId: 'control', projectId: 'p1', lease: true })
    first.ws.close()
    await first.gone()
    const back = await window(port)
    // Another machine's view, qualified by the hub, is not this host's to report missing
    expect(await back.call<{ missing: string[] }>('apps.holdViews', { instanceIds: [v.instanceId, 'm1.other-machine-view-id'] })).toEqual({ missing: [] })
    /*
     * Both views waited out the same grace and were swept together (#845); had the claim not held, slider's view
     * would have been closed in that sweep and its app stopped before control's, whose idle wait started after
     */
    await until(() => views.describe(unclaimed.instanceId), (d) => d === null, 8000)
    await until(() => statusOf('control'), (s) => s === 'stopped', 8000)
    expect(statusOf('slider')).toBe('running')
    expect(alive(pid)).toBe(true)
    expect(views.describe(v.instanceId)).not.toBeNull()
    back.ws.close()
  })

  it('a view opened without a lease (an older window) outlives the window as before', async () => {
    plant('slider', { home: 'home' })
    plant('control', { home: 'home' })
    const port = await start({ idleMs: 250 }, 300)
    const old = await window(port)
    const v = await old.call<Opened>('apps.openView', { appId: 'slider', projectId: 'p1' })
    const pid = v.toolResult._meta!['fixture/served-by']!
    // A leased view of the same window: once it is closed for want of a claim, and its app stopped, the grace is over (#845)
    const leased = await old.call<Opened>('apps.openView', { appId: 'control', projectId: 'p1', lease: true })
    old.ws.close()
    await old.gone()
    await until(() => views.describe(leased.instanceId), (d) => d === null, 8000)
    await until(() => statusOf('control'), (s) => s === 'stopped', 8000)
    expect(statusOf('slider')).toBe('running')
    expect(alive(pid)).toBe(true)
    expect(views.describe(v.instanceId)).not.toBeNull()
  })
})
