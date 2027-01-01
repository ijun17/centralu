import { afterEach, describe, expect, it, vi } from 'vitest'
import { request } from 'node:http'
import { HostServer } from '../../transport/server.js'
import { OriginPorts, type PortBook } from '../views/origin-ports.js'
import type { MiniappRef } from '../rules/ref.js'
import type { OriginMode } from '../views/origin-servers.js'
import type { RemoteViews } from '../views/remote-documents.js'
import { ViewHost, type ViewSource } from '../views/view-host.js'
import { VIEW_MIME_TYPE } from '../rules/view-html.js'
import { linkedViews } from './linked-views.js'
import { Qualifier } from '../../links/qualifier.js'
import { Router, type RoutedMachine } from '../../links/router.js'
import { METHOD_RIGHTS, ROUTES } from '../../rpc.js'

const HOST_ORIGIN = 'http://127.0.0.1:5174'

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c()
})

type Doc = { html: string; csp?: object }

function source(docs: Record<string, Doc>, modes: Record<string, OriginMode>): ViewSource {
  return {
    async readResource(app, uri) {
      const doc = docs[`${app.projectId ?? '_user'}/${app.appId} ${uri}`]
      if (!doc) throw new Error(`no such resource ${uri}`)
      return { contents: [{ uri, mimeType: VIEW_MIME_TYPE, text: doc.html, _meta: { ui: { csp: doc.csp } } }] }
    },
    originMode: (app) => modes[`${app.projectId ?? '_user'}/${app.appId}`] ?? 'opaque',
  }
}

function memoryBook() {
  const book: { raw: string | null } = { raw: null }
  const ports = new OriginPorts(
    { load: () => (book.raw ? (JSON.parse(book.raw) as PortBook) : null), save: (b) => void (book.raw = JSON.stringify(b)) },
    { log: () => {} },
  )
  return { ports, assigned: () => (book.raw ? (JSON.parse(book.raw) as PortBook).assigned : {}) }
}

function machine(docs: Record<string, Doc>, modes: Record<string, OriginMode> = {}) {
  const book = memoryBook()
  const views = new ViewHost({ allowedOrigins: [HOST_ORIGIN], source: source(docs, modes), ports: book.ports, hostPort: () => 17175, log: () => {} })
  closers.push(() => views.dispose())
  const m: RoutedMachine & { reachable: boolean; asked: unknown[]; answer?: (p: { instanceId: string }) => unknown } = {
    id: 'm1',
    name: 'Remote box',
    q: new Qualifier('m1'),
    reachable: true,
    asked: [],
    async call(method, params) {
      const p = params as { instanceId: string }
      if (method === 'miniapps.closeView') return views.close(p.instanceId)
      if (method !== 'miniapps.viewDocument') throw new Error(`unexpected ${method}`)
      this.asked.push(params)
      if (this.answer) return this.answer(p)
      const d = await views.document(p.instanceId)
      return { appId: d.app.appId, projectId: d.app.projectId, uri: d.uri, origin: d.origin, resource: d.resource }
    },
    lastKnown: () => null,
    askList: (_kind, ask) => ask(),
    hides: () => false,
  }
  return { views, m, book }
}

async function hub(m: RoutedMachine, own: { docs?: Record<string, Doc>; modes?: Record<string, OriginMode>; remote?: RemoteViews; port?: number } = {}) {
  const router = new Router({
    routes: ROUTES,
    local: async (method, params) => {
      if (method !== 'miniapps.closeView') throw new Error('This mini app view is not open')
      views.close((params as { instanceId: string }).instanceId)
    },
    machines: () => [m],
    reportsChanged: () => {},
  })
  const book = memoryBook()
  let port: number | null = null
  const views = new ViewHost({
    allowedOrigins: [HOST_ORIGIN],
    source: source(own.docs ?? {}, own.modes ?? {}),
    ports: book.ports,
    hostPort: () => port,
    remote: own.remote ?? linkedViews((method, params) => router.handle(method, params)),
    log: () => {},
  })
  const server = new HostServer({ rights: METHOD_RIGHTS, port: own.port ?? 0, token: 'tok', onRpc: async () => ({}), http: views })
  port = await server.listen()
  closers.push(async () => {
    await views.dispose()
    await server.close()
  })
  return { views, port, book, close: (instanceId: string) => router.handle('miniapps.closeView', { instanceId }) }
}

function get(url: string) {
  return new Promise<{ status: number; body: string; csp: string | undefined }>((resolve, reject) => {
    const u = new URL(url)
    const req = request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET', agent: false }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, csp: res.headers['content-security-policy'] as string | undefined }))
    })
    req.on('error', reject)
    req.end()
  })
}

async function laterGet(url: string) {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 60_000)
  try {
    return await get(url)
  } finally {
    clock.mockRestore()
  }
}

function pageConfig(body: string): Record<string, string> {
  const m = /<script type="application\/json" id="cc-view-config">(.*?)<\/script>/s.exec(body)
  if (!m?.[1]) throw new Error('no config block')
  return JSON.parse(m[1]) as Record<string, string>
}

async function shownAt(url: string, load = get) {
  const page = pageConfig((await load(url)).body)
  return page.mode === 'app' ? (await load(page.src!)).body : page.html
}

const BOARD: MiniappRef = { projectId: 'p1', appId: 'board' }
const HUB_BOARD: MiniappRef = { projectId: 'm1.p1', appId: 'board' }

describe('the hub serves a linked machine’s app views (security.md §6.10)', () => {
  it('from its own door, with the machine’s document under the hub’s own CSP, and nothing of the machine’s address', async () => {
    const remote = machine({
      'p1/board ui://board/main': {
        html: '<p id="from-the-machine">board</p>',
        csp: { connectDomains: ['https://api.example.com', 'http://127.0.0.1:17175'] },
      },
    })
    const { instanceId } = remote.views.open(BOARD, 'ui://board/main')
    const h = await hub(remote.m)

    const frame = await h.views.frame({ app: HUB_BOARD, instanceId: `m1.${instanceId}`, hostOrigin: HOST_ORIGIN })
    expect(frame.url).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${h.port}/[\\w-]{43}/views/m1\\.${instanceId}/$`))
    expect(frame.sandbox.csp.connectDomains).toEqual(['https://api.example.com'])
    expect(remote.m.asked).toEqual([{ instanceId }])

    const page = await get(frame.url)
    expect(page.status).toBe(200)
    expect(page.csp).toContain('connect-src https://api.example.com')
    expect(page.csp).not.toContain('127.0.0.1')
    const cfg = pageConfig(page.body)
    expect(cfg).toMatchObject({ mode: 'opaque', hostOrigin: HOST_ORIGIN, sandbox: 'allow-scripts allow-forms' })
    expect(cfg.html).toContain('from-the-machine')
    expect(cfg.html).toContain('<script')
    for (const text of [frame.url, page.body]) expect(text).not.toContain('17175')
    expect(remote.book.assigned()).toEqual({})
  })

  it('gives each machine’s per-app origin a port of the hub’s own, apart from the hub’s app of the same name', async () => {
    const html = (who: string) => ({ html: `<p>${who}</p>` })
    const remote = machine(
      { 'p1/board ui://board/main': html('remote project board'), '_user/board ui://board/main': html('remote user board') },
      { 'p1/board': 'app', '_user/board': 'app' },
    )
    const h = await hub(remote.m, {
      docs: { 'p1/board ui://board/main': html('hub project board'), '_user/board ui://board/main': html('hub user board') },
      modes: { 'p1/board': 'app', '_user/board': 'app' },
    })
    const remoteProject = `m1.${remote.views.open(BOARD, 'ui://board/main').instanceId}`
    const remoteUser = `m1.${remote.views.open({ projectId: null, appId: 'board' }, 'ui://board/main').instanceId}`
    const hubProject = h.views.open(BOARD, 'ui://board/main').instanceId
    const hubUser = h.views.open({ projectId: null, appId: 'board' }, 'ui://board/main').instanceId

    const served: Record<string, { appOrigin: string; src: string; body: string }> = {}
    for (const [name, app, id] of [
      ['remoteProject', HUB_BOARD, remoteProject],
      ['remoteUser', { projectId: null, appId: 'board' }, remoteUser],
      ['hubProject', BOARD, hubProject],
      ['hubUser', { projectId: null, appId: 'board' }, hubUser],
    ] as const) {
      const frame = await h.views.frame({ app, instanceId: id, hostOrigin: HOST_ORIGIN })
      const cfg = pageConfig((await get(frame.url)).body)
      expect(cfg.mode).toBe('app')
      const inner = await get(cfg.src!)
      expect(inner.status).toBe(200)
      served[name] = { appOrigin: cfg.appOrigin!, src: cfg.src!, body: inner.body }
    }
    expect(served.remoteProject!.body).toContain('remote project board')
    expect(served.remoteUser!.body).toContain('remote user board')
    expect(served.hubProject!.body).toContain('hub project board')
    expect(new Set(Object.values(served).map((s) => s.appOrigin)).size).toBe(4)
    expect(Object.keys(h.book.assigned()).sort()).toEqual(['_user/board', 'm1._user/board', 'm1.p1/board', 'p1/board'])
    expect(remote.book.assigned()).toEqual({})

    const swap = (src: string, id: string) => src.replace(/\/views\/[^/]+\/view$/, `/views/${id}/view`)
    expect((await get(swap(served.hubProject!.src, remoteProject))).status).toBe(404)
    expect((await get(swap(served.remoteProject!.src, hubProject))).status).toBe(404)
    expect((await get(swap(served.remoteProject!.src, remoteUser))).status).toBe(404)
    const at = (to: string) => served.remoteProject!.src.replace(served.remoteProject!.appOrigin, served[to]!.appOrigin)
    expect(await Promise.all(['remoteProject', 'remoteUser', 'hubProject'].map(async (to) => (await get(at(to))).status))).toEqual([200, 404, 404])
  })

  it('the instance decides the app, and a machine’s answer has to name its own machine', async () => {
    const remote = machine({ 'p1/board ui://board/main': { html: '<p>b</p>' } })
    const id = `m1.${remote.views.open(BOARD, 'ui://board/main').instanceId}`
    const h = await hub(remote.m)
    await expect(h.views.frame({ app: { projectId: 'm1.p1', appId: 'other' }, instanceId: id, hostOrigin: HOST_ORIGIN })).rejects.toThrow(/not open/)
    await expect(h.views.frame({ app: BOARD, instanceId: id, hostOrigin: HOST_ORIGIN })).rejects.toThrow(/not open/)

    const liar: RemoteViews = {
      document: async () => ({
        app: { projectId: 'm2.p1', appId: 'board' },
        uri: 'ui://board/main',
        origin: 'app',
        resource: { contents: [{ uri: 'ui://board/main', mimeType: VIEW_MIME_TYPE, text: '<p>b</p>' }] },
      }),
    }
    const h2 = await hub(remote.m, { remote: liar })
    await expect(h2.views.frame({ app: { projectId: 'm2.p1', appId: 'board' }, instanceId: id, hostOrigin: HOST_ORIGIN })).rejects.toThrow(/not open/)
    expect(h2.book.assigned()).toEqual({})
  })

  it.each(['opaque', 'app'] as const)('keeps nothing of a machine’s %s view once it is shown: fetched once, again when its page is loaded again, and as it is then though a reconnect asked for it before (#2792)', async (mode) => {
    const docs = { 'p1/board ui://board/main': { html: '<p>first</p>' } }
    const remote = machine(docs, { 'p1/board': mode })
    const id = `m1.${remote.views.open(BOARD, 'ui://board/main').instanceId}`
    const h = await hub(remote.m)
    const ask = () => h.views.frame({ app: HUB_BOARD, instanceId: id, hostOrigin: HOST_ORIGIN })
    const { url } = await ask()
    expect(await shownAt(url)).toContain('first')
    expect(remote.m.asked).toHaveLength(1)
    docs['p1/board ui://board/main'].html = '<p>second</p>'
    expect(await shownAt(url)).toContain('second')
    expect(remote.m.asked).toHaveLength(2)
    expect((await ask()).url).toBe(url)
    docs['p1/board ui://board/main'].html = '<p>third</p>'
    expect(await shownAt(url, laterGet)).toContain('third')
  })

  it('an instance closed on its machine is no longer served', async () => {
    const remote = machine({ 'p1/board ui://board/main': { html: '<p>b</p>' } })
    const { instanceId } = remote.views.open(BOARD, 'ui://board/main')
    const h = await hub(remote.m)
    const { url } = await h.views.frame({ app: HUB_BOARD, instanceId: `m1.${instanceId}`, hostOrigin: HOST_ORIGIN })
    remote.views.close(instanceId)
    await expect(h.views.frame({ app: HUB_BOARD, instanceId: `m1.${instanceId}`, hostOrigin: HOST_ORIGIN })).rejects.toThrow(/not open/)
    expect((await laterGet(url)).status).toBe(404)
  })

  it('a hub that never showed the view gives it an address all the same: nothing of the view is held on the hub (a swap)', async () => {
    const remote = machine({ 'p1/board ui://board/main': { html: '<p id="still">b</p>' } })
    const id = `m1.${remote.views.open(BOARD, 'ui://board/main').instanceId}`
    const first = await hub(remote.m)
    const url = (await first.views.frame({ app: HUB_BOARD, instanceId: id, hostOrigin: HOST_ORIGIN })).url
    const next = await hub(remote.m)
    expect((await get(url.replace(`:${first.port}/`, `:${next.port}/`))).status).toBe(404)
    const page = await laterGet((await next.views.frame({ app: HUB_BOARD, instanceId: id, hostOrigin: HOST_ORIGIN })).url)
    expect(page.status).toBe(200)
    expect(pageConfig(page.body).html).toContain('still')
  })

  it.each([
    { kept: 'machine', others: 'hub', closed: 'here' },
    { kept: 'machine', others: 'machine', closed: 'here' },
    { kept: 'hub', others: 'machine', closed: 'on the machine alone' },
  ] as const)('an open view of the $kept keeps its addresses after 1001 others of the $others, closed $closed', async ({ kept, others, closed }) => {
    const docs = { 'p1/board ui://board/main': { html: '<p>b</p>' } }
    const modes = { 'p1/board': 'app' } as const
    const remote = machine(docs, modes)
    const h = await hub(remote.m, { docs, modes })
    const shown = async (whose: 'hub' | 'machine') => {
      const { instanceId } = (whose === 'hub' ? h : remote).views.open(BOARD, 'ui://board/main')
      const id = whose === 'hub' ? instanceId : `m1.${instanceId}`
      const { url } = await h.views.frame({ app: whose === 'hub' ? BOARD : HUB_BOARD, instanceId: id, hostOrigin: HOST_ORIGIN })
      return { url, close: async () => (closed === 'here' ? h.close(id) : remote.views.close(instanceId)) }
    }

    const { url } = await shown(kept)
    const { src } = pageConfig((await get(url)).body)
    for (let i = 0; i < 1001; i++) await (await shown(others)).close()
    expect([(await get(src!)).status, (await get(url)).status]).toEqual([200, 200])
  })

  it('a machine’s view closed from here is found at neither address any more', async () => {
    const docs = { 'p1/board ui://board/main': { html: '<p>b</p>' } }
    const remote = machine(docs, { 'p1/board': 'app' })
    const h = await hub(remote.m)
    const id = `m1.${remote.views.open(BOARD, 'ui://board/main').instanceId}`
    const { url } = await h.views.frame({ app: HUB_BOARD, instanceId: id, hostOrigin: HOST_ORIGIN })
    const { src } = pageConfig((await get(url)).body)
    const statuses = async () => [(await get(url)).status, (await get(src!)).status]
    remote.m.reachable = false
    await expect(h.close(id)).rejects.toThrow()
    expect(await statuses()).toEqual([200, 200])
    remote.m.reachable = true
    await h.close(id)
    expect(await statuses()).toEqual([404, 404])
  })

  it('a machine that is away: the address fails, saying to retry, and the page is a 404', async () => {
    const remote = machine({ 'p1/board ui://board/main': { html: '<p>b</p>' } })
    const id = `m1.${remote.views.open(BOARD, 'ui://board/main').instanceId}`
    const h = await hub(remote.m)
    const { url } = await h.views.frame({ app: HUB_BOARD, instanceId: id, hostOrigin: HOST_ORIGIN })
    remote.m.reachable = false
    const err = await h.views.frame({ app: HUB_BOARD, instanceId: id, hostOrigin: HOST_ORIGIN }).catch((e: unknown) => e)
    expect(err).toMatchObject({ retryable: true, data: { machine: 'm1', reason: 'unreachable' } })
    expect((await laterGet(url)).status).toBe(404)
  })

  it('a machine the person disconnected: the view tells the person where to connect it', async () => {
    const remote = machine({ 'p1/board ui://board/main': { html: '<p>b</p>' } })
    const id = `m1.${remote.views.open(BOARD, 'ui://board/main').instanceId}`
    const h = await hub(Object.assign(remote.m, { reachable: false, down: { waitsForPerson: true } }))
    const err = await h.views.frame({ app: HUB_BOARD, instanceId: id, hostOrigin: HOST_ORIGIN }).catch((e: unknown) => e)
    expect(err).toMatchObject({ message: `${remote.m.name} is not connected. Connect it in Settings → Machines, then try again.`, data: { machine: 'm1' } })
  })

  it('a newer machine’s answer opens, and an origin mode the hub does not know is opaque', async () => {
    const remote = machine({})
    remote.m.answer = () => ({
      appId: 'board',
      projectId: 'p1',
      uri: 'ui://board/main',
      origin: 'per-session',
      resource: { contents: [{ uri: 'ui://board/main', mimeType: VIEW_MIME_TYPE, text: '<p id="from-a-newer-machine">b</p>' }] },
      laterField: { a: 1 },
    })
    const h = await hub(remote.m)
    const frame = await h.views.frame({ app: HUB_BOARD, instanceId: 'm1.aaaaaaaaaaaaaaaaaaaaaa', hostOrigin: HOST_ORIGIN })
    const page = await get(frame.url)
    expect(page.status).toBe(200)
    expect(pageConfig(page.body)).toMatchObject({ mode: 'opaque' })
    expect(pageConfig(page.body).html).toContain('from-a-newer-machine')
    expect(h.book.assigned()).toEqual({})
  })

  it('an id of a machine that is not linked is not open, and nothing is asked', async () => {
    const remote = machine({})
    const h = await hub(remote.m)
    await expect(h.views.frame({ app: { projectId: 'm9.p1', appId: 'board' }, instanceId: 'm9.aaaaaaaaaaaaaaaaaaaaaa', hostOrigin: HOST_ORIGIN })).rejects.toThrow(/not open/)
    expect(remote.m.asked).toEqual([])
  })
})
