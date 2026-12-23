import { createHmac, randomBytes } from 'node:crypto'
import type { Server } from 'node:http'
import { MACHINE_ID_RE, RpcMethods, USER_APP_SCOPE, appKeyOf, sameApp } from '@cc/protocol'
import type { HomeView } from './home-view.js'
import { createHttpHandler, type HttpRoute } from '../../transport/http.js'
import { withDragRelay } from './drag-relay.js'
import { allowAttribute, approvedPermissions, buildProxyCsp, buildViewCsp, type ViewCspDomains, type ViewPermissions } from './csp.js'
import type { OriginPorts } from './origin-ports.js'
import { PROXY_SCRIPT_HASH, proxyPageHtml } from './proxy-page.js'
import { viewDocumentFromResource, type ViewDocument } from './view-document.js'
import { rpcError } from '../../kernel/rpc-error.js'

export type MiniappRef = { projectId: string | null; appId: string }

export type OriginMode = 'opaque' | 'app'

export interface ViewSource {
  readResource(app: MiniappRef, uri: string): Promise<unknown>
  originMode?(app: MiniappRef): OriginMode
  retain?(app: MiniappRef): () => void
  exists?(app: MiniappRef): boolean
  onAppsChanged?(listener: () => void): () => void
}

export type ViewFrame = {
  url: string
  allow: string
  sandbox: { csp: Required<ViewCspDomains>; permissions: ViewPermissions }
}

type HomeOpen = { key: string; outcome?: HomeView; error?: string }
export type OpenView = { id: string; app: MiniappRef; uri: string; leased?: boolean; home?: HomeOpen }

type Lease = { holder: number | null; orphanSince: number | null }

export type RemoteViewDocument = { app: MiniappRef; uri: string; origin: OriginMode; resource: unknown }

export interface RemoteViews {
  document(instanceId: string): Promise<RemoteViewDocument>
}

type Instance = {
  id: string
  app: MiniappRef
  uri: string
  doc: ViewDocument | null
  release: (() => void) | null
  lease: Lease | null
  home?: HomeOpen
}

type Shown = { app: MiniappRef; uri: string; doc: ViewDocument; mode: OriginMode; key: string; own: boolean }

type Origin = { app: MiniappRef | null; pending: Promise<{ port: number; server: Server }> }

export type ViewHostOptions = {
  secret: string
  allowedOrigins: readonly string[]
  source: ViewSource | null
  ports: OriginPorts
  hostPort: () => number | null
  remote?: RemoteViews | null
  log?: (line: string) => void
  leaseGraceMs?: number
}

export const MAX_INSTANCES = 1000

export const LEASE_GRACE_MS = 5 * 60_000

const INSTANCE_ID = /^[A-Za-z0-9_-]{16,64}$/
const REMOTE_INSTANCE_ID = new RegExp(`^(${MACHINE_ID_RE.source.replace(/^\^|\$$/g, '')})\\.[A-Za-z0-9_-]{16,64}$`)

const REMOTE_DOC_TTL_MS = 15_000
const REMOTE_DOC_CAP = 64

const SANDBOX_OPAQUE = 'allow-scripts allow-forms'
const SANDBOX_MINIAPP = 'allow-scripts allow-same-origin allow-forms'

function fail(message: string): never {
  throw rpcError(message)
}

export class ViewHost {
  private readonly instances = new Map<string, Instance>()
  private readonly openingHomes = new Map<string, Promise<HomeView>>()
  private readonly origins = new Map<string, Origin>()
  private readonly closingOrigins = new Map<string, Promise<void>>()
  private readonly unsubscribeApps: (() => void) | null
  private readonly remoteDocs = new Map<string, { shown: Shown; at: number }>()
  private readonly allowed: ReadonlySet<string>
  private readonly log: (line: string) => void
  private disposed = false
  private readonly leaseGraceMs: number
  private sweepTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly opts: ViewHostOptions) {
    this.allowed = new Set(opts.allowedOrigins.filter((o) => o !== '' && o !== 'null'))
    this.log = opts.log ?? ((line) => console.error(line))
    this.leaseGraceMs = opts.leaseGraceMs ?? LEASE_GRACE_MS
    this.unsubscribeApps = opts.source?.onAppsChanged?.(() => this.closeGoneOrigins()) ?? null
  }

  static originKey(app: MiniappRef): string {
    return appKeyOf(app.projectId, app.appId)
  }

  open(app: MiniappRef, uri: string, holder?: number): { instanceId: string } {
    const ref = { projectId: app.projectId ?? null, appId: app.appId }
    const release = this.opts.source?.retain?.(ref) ?? null
    const id = randomBytes(16).toString('base64url')
    if (this.instances.size >= MAX_INSTANCES) {
      const oldest = this.instances.keys().next().value
      if (oldest !== undefined) this.drop(oldest)
    }
    const lease = holder === undefined ? null : { holder, orphanSince: null }
    this.instances.set(id, { id, app: ref, uri, doc: null, release, lease })
    return { instanceId: id }
  }

  homeOpen(app: MiniappRef, key: string, holder?: number): Promise<HomeView> | null {
    const inst = [...this.instances.values()].find((i) => i.home?.key === key)
    if (!inst) return null
    if (!sameApp(inst.app, app)) fail('This open key belongs to another mini app')
    if (inst.home!.outcome) {
      if (holder !== undefined) this.hold([inst.id], holder)
      return Promise.resolve(inst.home!.outcome!)
    }
    if (inst.home!.error) return Promise.reject(new Error(inst.home!.error))
    const opening = this.openingHomes.get(inst.id)
    if (opening) {
      if (holder !== undefined) this.hold([inst.id], holder)
      return opening
    }
    return Promise.reject(new Error(
      'Host restarted while the home tool was running — the mini app may or may not have done this; check before opening again',
    ))
  }

  rememberHome(instanceId: string, key: string, work: () => Promise<HomeView>): Promise<HomeView> {
    const inst = this.instances.get(instanceId)!
    inst.home = { key }
    const opening = work().then((outcome) => {
      inst.home!.outcome = outcome
      return outcome
    }, (e: unknown) => {
      inst.home!.error = e instanceof Error ? e.message : String(e)
      inst.release?.()
      inst.release = null
      inst.lease = { holder: null, orphanSince: Date.now() }
      this.scheduleSweep()
      throw e
    }).finally(() => this.openingHomes.delete(instanceId))
    this.openingHomes.set(instanceId, opening)
    return opening
  }

  close(instanceId: string): void {
    this.drop(instanceId)
  }

  hold(instanceIds: readonly string[], holder: number): string[] {
    const missing: string[] = []
    for (const id of instanceIds) {
      if (!INSTANCE_ID.test(id)) continue
      const inst = this.instances.get(id)
      if (!inst) missing.push(id)
      else if (inst.lease) inst.lease = { holder, orphanSince: null }
    }
    return missing
  }

  holderGone(holder: number, now = Date.now()): void {
    let orphaned = false
    for (const inst of this.instances.values()) {
      if (inst.lease?.holder !== holder) continue
      inst.lease = { holder: null, orphanSince: now }
      orphaned = true
    }
    if (orphaned) this.scheduleSweep()
  }

  sweepUnclaimed(now = Date.now()): number {
    let closed = 0
    for (const inst of [...this.instances.values()]) {
      const since = inst.lease?.orphanSince
      if (since === null || since === undefined || now - since < this.leaseGraceMs) continue
      this.drop(inst.id)
      closed++
    }
    if (closed > 0) this.log(`[agent-host] closed ${closed} mini app view${closed === 1 ? '' : 's'} no window claimed`)
    if ([...this.instances.values()].some((i) => i.lease?.orphanSince != null)) this.scheduleSweep()
    return closed
  }

  private scheduleSweep(): void {
    if (this.sweepTimer || this.disposed) return
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = null
      this.sweepUnclaimed()
    }, this.leaseGraceMs + 1000)
    this.sweepTimer.unref?.()
  }

  list(): OpenView[] {
    return [...this.instances.values()].map((i) => ({ id: i.id, app: { ...i.app }, uri: i.uri, ...(i.lease ? { leased: true } : {}), ...(i.home ? { home: i.home } : {}) }))
  }

  restore(views: readonly OpenView[], now = Date.now()): string[] {
    const opened: string[] = []
    for (const v of views) {
      if (typeof v?.id !== 'string' || !INSTANCE_ID.test(v.id) || this.instances.has(v.id)) continue
      if (typeof v.uri !== 'string' || typeof v.app?.appId !== 'string') continue
      if (this.instances.size >= MAX_INSTANCES) break
      const ref = { projectId: v.app.projectId ?? null, appId: v.app.appId }
      let release: (() => void) | null
      try {
        release = this.opts.source?.retain?.(ref) ?? null
      } catch (err) {
        this.log(`[agent-host] view ${v.uri} (${ViewHost.originKey(ref)}) not restored: ${(err as Error).message}`)
        continue
      }
      let lease = v.leased === true ? { holder: null, orphanSince: now } : null
      let home: HomeOpen | undefined
      if (v.home && typeof v.home.key === 'string' && RpcMethods['apps.openView'].params.shape.openKey.safeParse(v.home.key).success) {
        const outcome = RpcMethods['apps.openView'].result.safeParse(v.home.outcome)
        home = { key: v.home.key, ...(outcome.success && outcome.data.instanceId === v.id ? { outcome: outcome.data as HomeView } : {}),
          ...(typeof v.home.error === 'string' ? { error: v.home.error } : {}) }
      }
      if (home && !home.outcome) {
        release?.()
        release = null
        lease = { holder: null, orphanSince: now }
      }
      this.instances.set(v.id, { id: v.id, app: ref, uri: v.uri, doc: null, release, lease, ...(home ? { home } : {}) })
      opened.push(v.id)
    }
    if (opened.some((id) => this.instances.get(id)?.lease)) this.scheduleSweep()
    return opened
  }

  describe(instanceId: string): { app: MiniappRef; uri: string } | null {
    const inst = this.instances.get(instanceId)
    return inst ? { app: { ...inst.app }, uri: inst.uri } : null
  }

  async frame(p: { app: MiniappRef; instanceId: string; hostOrigin: string }): Promise<ViewFrame> {
    const remote = REMOTE_INSTANCE_ID.test(p.instanceId)
    const inst = remote ? undefined : this.instances.get(p.instanceId)
    if (!remote && (!inst || !sameApp(inst.app, p.app))) fail('This mini app view is not open')
    if (!this.allowed.has(p.hostOrigin)) fail(`Mini app views cannot be shown from origin ${p.hostOrigin}`)
    const port = this.opts.hostPort()
    if (port === null) fail('The host is not listening yet')
    const shown = inst ? await this.localShown(inst, true) : await this.remoteShown(p.instanceId)
    if (!sameApp(shown.app, p.app)) fail('This mini app view is not open')
    const csp = buildViewCsp(shown.doc.csp)
    if (csp.dropped.length) {
      this.log(`[agent-host] view ${shown.uri} (${shown.key}): CSP entries not allowed: ${csp.dropped.join(', ')}`)
    }
    if (shown.mode === 'app') await this.originServer(shown)
    return {
      url: `http://127.0.0.1:${port}/${this.opts.secret}/views/${p.instanceId}/?${new URLSearchParams({ host: p.hostOrigin })}`,
      allow: allowAttribute(shown.doc.permissions),
      sandbox: { csp: csp.approved, permissions: approvedPermissions(shown.doc.permissions) },
    }
  }

  async document(instanceId: string): Promise<RemoteViewDocument> {
    const inst = INSTANCE_ID.test(instanceId) ? this.instances.get(instanceId) : undefined
    if (!inst) fail('This mini app view is not open')
    const resource = await this.source().readResource(inst.app, inst.uri)
    return { app: { ...inst.app }, uri: inst.uri, origin: this.originMode(inst.app), resource }
  }

  static remoteOriginKey(machine: string, app: MiniappRef): string {
    return app.projectId !== null ? appKeyOf(app.projectId, app.appId) : `${machine}.${USER_APP_SCOPE}/${app.appId}`
  }

  async readResource(app: MiniappRef, uri: string, instanceId?: string): Promise<unknown> {
    if (instanceId !== undefined) {
      const inst = this.instances.get(instanceId)
      if (!inst || !sameApp(inst.app, app)) fail('This mini app view is not open')
    }
    return this.source().readResource(app, uri)
  }

  get routes(): HttpRoute[] {
    return [
      {
        method: 'GET',
        path: /\/views\/([A-Za-z0-9_.-]+)\//,
        handle: (req) => this.proxyPage(req.params[0] ?? '', req.query.get('host')),
      },
    ]
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.unsubscribeApps?.()
    if (this.sweepTimer) clearTimeout(this.sweepTimer)
    this.sweepTimer = null
    for (const id of [...this.instances.keys()]) this.drop(id)
    this.remoteDocs.clear()
    for (const key of [...this.origins.keys()]) this.closeOrigin(key)
    await Promise.all(this.closingOrigins.values())
  }

  private drop(instanceId: string): void {
    const inst = this.instances.get(instanceId)
    if (!inst) return
    this.instances.delete(instanceId)
    inst.release?.()
    if (!this.disposed) this.closeGoneOrigins()
  }

  private closeGoneOrigins(): void {
    const exists = this.opts.source?.exists
    if (!exists) return
    for (const [key, origin] of this.origins) {
      if (!origin.app || exists(origin.app)) continue
      if ([...this.instances.values()].some((i) => ViewHost.originKey(i.app) === key)) continue
      this.closeOrigin(key)
    }
  }

  private closeOrigin(key: string): void {
    const origin = this.origins.get(key)
    if (!origin) return
    this.origins.delete(key)
    const closing = origin.pending.then(
      ({ server }) =>
        new Promise<void>((r) => {
          server.closeAllConnections()
          server.close(() => r())
        }),
      () => {},
    )
    this.closingOrigins.set(key, closing)
    void closing.then(() => {
      if (this.closingOrigins.get(key) === closing) this.closingOrigins.delete(key)
    })
  }

  private source(): ViewSource {
    return this.opts.source ?? fail('Mini app views are unavailable: the mini app runtime is not running')
  }

  private originMode(app: MiniappRef): OriginMode {
    return this.opts.source?.originMode?.(app) === 'app' ? 'app' : 'opaque'
  }

  private async readDocument(inst: Instance): Promise<ViewDocument> {
    return viewDocumentFromResource(await this.source().readResource(inst.app, inst.uri), inst.uri)
  }

  private async localShown(inst: Instance, fresh: boolean): Promise<Shown> {
    const doc = fresh || !inst.doc ? await this.readDocument(inst) : inst.doc
    inst.doc = doc
    return { app: inst.app, uri: inst.uri, doc, mode: this.originMode(inst.app), key: ViewHost.originKey(inst.app), own: true }
  }

  private async remoteShown(instanceId: string): Promise<Shown> {
    const machine = REMOTE_INSTANCE_ID.exec(instanceId)?.[1]
    const remote = this.opts.remote
    if (!machine || !remote) fail('This mini app view is not open')
    const d = await remote.document(instanceId)
    const app = { projectId: d.app.projectId ?? null, appId: d.app.appId }
    if (app.projectId !== null && !app.projectId.startsWith(`${machine}.`)) fail('This mini app view is not open')
    const shown: Shown = {
      app,
      uri: d.uri,
      doc: viewDocumentFromResource(d.resource, d.uri),
      mode: d.origin === 'app' ? 'app' : 'opaque',
      key: ViewHost.remoteOriginKey(machine, app),
      own: false,
    }
    this.remoteDocs.delete(instanceId)
    this.remoteDocs.set(instanceId, { shown, at: Date.now() })
    while (this.remoteDocs.size > REMOTE_DOC_CAP) {
      const oldest = this.remoteDocs.keys().next().value
      if (oldest === undefined) break
      this.remoteDocs.delete(oldest)
    }
    return shown
  }

  private async servedView(instanceId: string): Promise<Shown | null> {
    if (INSTANCE_ID.test(instanceId)) {
      const inst = this.instances.get(instanceId)
      return inst ? this.localShown(inst, false).catch(() => null) : null
    }
    if (!REMOTE_INSTANCE_ID.test(instanceId)) return null
    const cached = this.remoteDocs.get(instanceId)
    if (cached && Date.now() - cached.at < REMOTE_DOC_TTL_MS) return cached.shown
    return this.remoteShown(instanceId).catch(() => null)
  }

  private async proxyPage(instanceId: string, hostOrigin: string | null) {
    if (hostOrigin === null || !this.allowed.has(hostOrigin)) return null
    const shown = await this.servedView(instanceId)
    if (!shown) return null
    const { doc } = shown
    const allow = allowAttribute(doc.permissions)
    if (shown.mode === 'app') {
      const { port } = await this.originServer(shown)
      const appOrigin = `http://127.0.0.1:${port}`
      return {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': buildProxyCsp(PROXY_SCRIPT_HASH, appOrigin) },
        body: proxyPageHtml({
          mode: 'app',
          hostOrigin,
          sandbox: SANDBOX_MINIAPP,
          allow,
          appOrigin,
          src: `${appOrigin}/${this.originSecret(shown.key)}/views/${instanceId}/view`,
        }),
      }
    }
    return {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': buildViewCsp(doc.csp).policy },
      body: proxyPageHtml({ mode: 'opaque', hostOrigin, sandbox: SANDBOX_OPAQUE, allow, html: withDragRelay(doc.html) }),
    }
  }

  private originSecret(key: string): string {
    return createHmac('sha256', this.opts.secret).update(`view-origin\0${key}`).digest('base64url')
  }

  private originServer(shown: Shown): Promise<{ port: number; server: Server }> {
    if (this.disposed) fail('The host is shutting down')
    const key = shown.key
    const known = this.origins.get(key)
    if (known) return known.pending
    const handler = createHttpHandler({
      secret: this.originSecret(key),
      routes: [
        {
          method: 'GET',
          path: /\/views\/([A-Za-z0-9_.-]+)\/view/,
          handle: (req) => this.originDocument(key, req.params[0] ?? ''),
        },
      ],
    })
    const closing = this.closingOrigins.get(key) ?? Promise.resolve()
    const pending = closing.then(() => this.opts.ports.serve(key, handler))
    const origin: Origin = { app: shown.own ? { ...shown.app } : null, pending }
    pending.catch(() => {
      if (this.origins.get(key) === origin) this.origins.delete(key)
    })
    this.origins.set(key, origin)
    return pending
  }

  private async originDocument(key: string, instanceId: string) {
    const inst = INSTANCE_ID.test(instanceId) ? this.instances.get(instanceId) : undefined
    if (inst && ViewHost.originKey(inst.app) !== key) return null
    const shown = await this.servedView(instanceId)
    if (!shown || shown.key !== key) return null
    return {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': buildViewCsp(shown.doc.csp).policy },
      body: withDragRelay(shown.doc.html),
    }
  }
}
