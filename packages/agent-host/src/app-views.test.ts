import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ToolName } from '@cc/protocol'
import type { AgentAdapter } from './adapters/contract.js'
import { runtimeViewSource, Miniapps, MANIFEST_FILE, OriginPorts, ViewHost, withDragRelay } from './miniapps/miniapps.test-helpers.js'
import type { RuntimeTiming, PortBook } from './miniapps/port.js'
import { PROJECT_MINIAPPS, plantMiniapp, until } from './miniapps/runtime/test-helpers.js'
import { Store } from './dev-services/store.js'
import { METHOD_RIGHTS, createRpcHandler } from './rpc.js'
import { testHost } from './test-host.js'
import { HostServer } from './transport/server.js'
import { SLOW } from '../../../tooling/test-timing.js'
import { alive } from './process.test-helpers.js'
import { removeTree } from './temp-dir.test-helpers.js'

const FIXTURE = fileURLToPath(new URL('./miniapps/runtime/test-fixtures/app.mjs', import.meta.url))
const SECRET = 'app-views-test-secret-0123456789abcdef'
const HOST_ORIGIN = 'http://127.0.0.1:5174'

let fixture = ''
let projRoot = ''
let rt: Miniapps
let views: ViewHost
let server: HostServer
let book: PortBook | null
let rpc: ReturnType<typeof createRpcHandler>
let store: Store

const ref = (appId: string) => ({ projectId: 'p1', appId })
const appsDir = () => join(projRoot, ...PROJECT_MINIAPPS)
const plant = (id: string, over: Record<string, unknown> = {}) =>
  plantMiniapp(appsDir(), id, { server: { command: process.execPath, args: [FIXTURE, '--mode', 'view'] }, ...over })

async function start(timing: Partial<RuntimeTiming> = {}) {
  rt = new Miniapps({
    projects: () => [{ id: 'p1', path: projRoot, trusted: true }],
    dataRoot: join(fixture, 'data'),
    reservedIds: [],
    watchFlushMs: 50,
    timing: { idleMs: 60_000, graceMs: 1_000, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000, ...timing },
  })
  rt.refresh()
  let port: number | null = null
  views = new ViewHost({
    secret: SECRET,
    allowedOrigins: [HOST_ORIGIN],
    source: runtimeViewSource(rt),
    ports: new OriginPorts({ load: () => book, save: (b) => void (book = structuredClone(b)) }, { log: () => {} }),
    hostPort: () => port,
    log: () => {},
  })
  store = new Store()
  const adapters = new Map<ToolName, AgentAdapter>()
  rpc = createRpcHandler(testHost(store, adapters, () => {}), adapters, { externalApps: rt, views })
  server = new HostServer({ rights: METHOD_RIGHTS, port: 0, token: 'tok', onRpc: rpc, http: { secret: SECRET, routes: views.routes } })
  port = await server.listen()
}

function get(url: string) {
  return new Promise<{ status: number; body: string; csp: string }>((resolve, reject) => {
    const u = new URL(url)
    const req = request({ host: u.hostname, port: u.port, path: u.pathname + u.search }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, csp: String(res.headers['content-security-policy'] ?? '') }))
    })
    req.on('error', reject)
    req.end()
  })
}

function pageConfig(body: string): Record<string, string> {
  const m = /<script type="application\/json" id="cc-view-config">(.*?)<\/script>/s.exec(body)
  if (!m?.[1]) throw new Error('no config block')
  return JSON.parse(m[1]) as Record<string, string>
}

async function servingPid(appId: string): Promise<number> {
  const out = (await rpc('apps.invoke', { appId, projectId: 'p1', name: 'get_interval', args: {} })) as { result: { _meta: Record<string, number> } }
  return out.result._meta['fixture/served-by']!
}

beforeEach(() => {
  fixture = realpathSync(mkdtempSync(join(tmpdir(), 'cc-app-views-')))
  projRoot = join(fixture, 'proj')
  mkdirSync(join(fixture, 'data'))
  mkdirSync(projRoot)
  book = null
})

afterEach(async () => {
  await views?.dispose()
  await rt?.dispose()
  await server?.close()
  store?.close()
})

describe('the view document is what the runtime read from the app', () => {
  it("apps.viewFrame's proxy page carries the HTML the app process served and the CSP that document declared", async () => {
    plant('slider')
    await start()
    const { instanceId } = views.open(ref('slider'), 'ui://fixture/main')

    const frame = (await rpc('apps.viewFrame', { appId: 'slider', projectId: 'p1', instanceId, hostOrigin: HOST_ORIGIN })) as { url: string; sandbox: { csp: { connectDomains: string[] } } }
    expect(frame.sandbox.csp.connectDomains).toEqual(['https://api.fixture.test'])
    const page = await get(frame.url)
    expect(page.status).toBe(200)
    const pid = await servingPid('slider')
    expect(pageConfig(page.body).html).toBe(withDragRelay(`<!doctype html><p id="served">view from mini app process ${pid}</p>`))
    expect(page.csp).toContain('connect-src https://api.fixture.test')

    const read = (await rpc('apps.readResource', { appId: 'slider', projectId: 'p1', uri: 'ui://fixture/main', instanceId })) as { contents: { text: string }[] }
    expect(read.contents[0]?.text).toContain(`view from mini app process ${pid}`)
  })

  it('the view of a nonexistent app does not open', async () => {
    await start()
    expect(() => views.open(ref('ghost'), 'ui://ghost/main')).toThrow(/There is no such mini app/)
  })
})

describe("the origin method is decided by the manifest's view.origin", () => {
  it('only an app that requested it gets a per-app port; an app that did not request it renders with an opaque origin', async () => {
    plant('mapper', { view: { origin: 'app' } })
    plant('plain')
    await start()

    const optIn = views.open(ref('mapper'), 'ui://fixture/main')
    const optInPage = await get((await views.frame({ app: ref('mapper'), instanceId: optIn.instanceId, hostOrigin: HOST_ORIGIN })).url)
    const appPort = book?.assigned['p1/mapper']
    expect(appPort).toBeGreaterThanOrEqual(20000)
    expect(appPort).toBeLessThanOrEqual(32767)
    expect(pageConfig(optInPage.body)).toMatchObject({ mode: 'app', appOrigin: `http://127.0.0.1:${appPort}` })
    const doc = await get(pageConfig(optInPage.body).src!)
    expect(doc.body).toContain('view from mini app process')

    const plain = views.open(ref('plain'), 'ui://fixture/main')
    const plainPage = await get((await views.frame({ app: ref('plain'), instanceId: plain.instanceId, hostOrigin: HOST_ORIGIN })).url)
    expect(pageConfig(plainPage.body)).toMatchObject({ mode: 'opaque', sandbox: 'allow-scripts allow-forms' })
    expect(Object.keys(book?.assigned ?? {})).toEqual(['p1/mapper'])
  })
})

describe('an open view holds the app open', () => {
  it('the idle shutdown does not fire while the view is open, and the countdown starts once it is closed', async () => {
    plant('slider')
    await start({ idleMs: 250 })
    const { instanceId } = views.open(ref('slider'), 'ui://fixture/main')
    const pid = await servingPid('slider')
    await new Promise((r) => setTimeout(r, 900))
    expect(alive(pid)).toBe(true)

    views.close(instanceId)
    await until(() => alive(pid), (a) => a === false, 3000)
    expect(rt.list().find((a) => a.appId === 'slider')?.status).toBe('stopped')
  })

  it('holds the newly started app open even when the manifest changes while the view is open', async () => {
    plant('slider')
    await start({ idleMs: 250 })
    const { instanceId } = views.open(ref('slider'), 'ui://fixture/main')
    const first = await servingPid('slider')

    const manifestPath = join(appsDir(), 'slider', MANIFEST_FILE)
    const m = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
    writeFileSync(manifestPath, JSON.stringify({ ...m, description: 'edited while the view is open' }))
    await until(() => rt.list().find((a) => a.appId === 'slider')?.status, (s) => s === 'stopped')
    const second = await servingPid('slider')
    expect(second).not.toBe(first)

    await new Promise((r) => setTimeout(r, 900))
    expect(alive(second)).toBe(true)
    views.close(instanceId)
    await until(() => alive(second), (a) => a === false, 3000)
  })

  it('a view that was never closed is still released when ViewHost shuts down', async () => {
    plant('slider')
    await start({ idleMs: 250 })
    views.open(ref('slider'), 'ui://fixture/main')
    const pid = await servingPid('slider')
    await views.dispose()
    await until(() => alive(pid), (a) => a === false, 3000)
  })
})

describe("a removed app's origin server goes with it (#392)", () => {
  const listening = (port: number) =>
    new Promise<boolean>((resolve) => {
      const s = connect({ host: '127.0.0.1', port })
      s.once('connect', () => {
        s.destroy()
        resolve(true)
      })
      s.once('error', () => resolve(false))
    })
  const originPort = async (appId: string) => {
    const { instanceId } = views.open(ref(appId), 'ui://fixture/main')
    await views.frame({ app: ref(appId), instanceId, hostOrigin: HOST_ORIGIN })
    return { instanceId, port: book!.assigned[`p1/${appId}`]! }
  }
  const removeApp = async (appId: string) => {
    const pid = await servingPid(appId)
    await rt.restart(ref(appId))
    await until(() => alive(pid), (a) => a === false, 5_000)
    await removeTree(join(appsDir(), appId))
    rt.refresh()
  }

  it('closes once the app is removed and its last view is closed; another app keeps its own, and the port stays assigned', async () => {
    plant('mapper', { view: { origin: 'app' } })
    plant('atlas', { view: { origin: 'app' } })
    await start()
    const mapper = await originPort('mapper')
    const atlas = await originPort('atlas')
    expect(await listening(mapper.port)).toBe(true)

    await removeApp('mapper')
    await until(() => rt.exists(ref('mapper')), (e) => e === false)
    await new Promise((r) => setTimeout(r, 50))
    expect(await listening(mapper.port)).toBe(true)

    views.close(mapper.instanceId)
    await expect.poll(() => listening(mapper.port), { timeout: 3_000 * SLOW }).toBe(false)
    expect(await listening(atlas.port)).toBe(true)
    expect(book!.assigned['p1/mapper']).toBe(mapper.port)
  }, 20_000 * SLOW)

  it('closes when the app is removed with no view open, and an app put back is served on its own port again', async () => {
    plant('mapper', { view: { origin: 'app' } })
    await start()
    const first = await originPort('mapper')
    views.close(first.instanceId)
    expect(await listening(first.port)).toBe(true)

    await removeApp('mapper')
    await expect.poll(() => listening(first.port), { timeout: 3_000 * SLOW }).toBe(false)

    plant('mapper', { view: { origin: 'app' } })
    rt.refresh()
    const again = await originPort('mapper')
    expect(again.port).toBe(first.port)
    expect(await listening(again.port)).toBe(true)
  }, 20_000 * SLOW)
})
