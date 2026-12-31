import { randomBytes } from 'node:crypto'
import { RpcMethods, sameApp } from '@cc/protocol'
import type { HomeView } from './home-view.js'
import type { HttpResponse } from '../../transport/http.js'
import { PageAddresses } from '../../transport/page-addresses.js'
import { withDragRelay } from './drag-relay.js'
import { allowAttribute, approvedPermissions, buildProxyCsp, buildViewCsp, type ViewCspDomains, type ViewPermissions } from './csp.js'
import type { OriginPorts } from './origin-ports.js'
import { originKey, OriginServers, type OriginMode, type ShownView } from './origin-servers.js'
import { PROXY_SCRIPT_HASH, proxyPageHtml } from './proxy-page.js'
import { isRemoteInstance, RemoteDocuments, type RemoteViewDocument, type RemoteViews } from './remote-documents.js'
import { viewDocumentFromResource, type ViewDocument } from './view-document.js'
import { rpcError } from '../../kernel/rpc-error.js'
import type { MiniappRef } from '../rules/ref.js'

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

type ViewPage = { instanceId: string; hostOrigin: string }

type Lease = { holder: number | null; orphanSince: number | null }

type Linked = { id: string; lease: Lease }

export type LinkedViewStore = { read(): string[]; write(ids: readonly string[]): void; close(instanceId: string): Promise<unknown> }

type Instance = {
  id: string
  app: MiniappRef
  uri: string
  doc: ViewDocument | null
  release: (() => void) | null
  lease: Lease | null
  home?: HomeOpen
}

export type ViewHostOptions = {
  allowedOrigins: readonly string[]
  source: ViewSource | null
  ports: OriginPorts
  hostPort: () => number | null
  remote?: RemoteViews | null
  linked?: LinkedViewStore
  log?: (line: string) => void
  leaseGraceMs?: number
}

export const MAX_INSTANCES = 1000

export const LEASE_GRACE_MS = 5 * 60_000

const INSTANCE_ID = /^[A-Za-z0-9_-]{16,64}$/

const SANDBOX_OPAQUE = 'allow-scripts allow-forms'
const SANDBOX_MINIAPP = 'allow-scripts allow-same-origin allow-forms'

const viewPath = (instanceId: string): string => `views/${instanceId}/`

function fail(message: string): never {
  throw rpcError(message)
}

export class ViewHost {
  private readonly instances = new Map<string, Instance>()
  private readonly pages = new PageAddresses<ViewPage>(MAX_INSTANCES, (page) => this.instances.has(page.instanceId))
  private readonly originPages = new PageAddresses<string>(MAX_INSTANCES, (instanceId) => this.instances.has(instanceId))
  private readonly openingHomes = new Map<string, Promise<HomeView>>()
  private readonly origins: OriginServers
  private readonly remotes: RemoteDocuments
  private readonly linked = new Map<string, Linked>()
  private readonly closing = new Set<string>()
  private readonly unsubscribeApps: (() => void) | null
  private readonly allowed: ReadonlySet<string>
  private readonly log: (line: string) => void
  private disposed = false
  private readonly leaseGraceMs: number
  private sweepTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly opts: ViewHostOptions) {
    this.allowed = new Set(opts.allowedOrigins.filter((o) => o !== '' && o !== 'null'))
    this.log = opts.log ?? ((line) => console.error(line))
    this.leaseGraceMs = opts.leaseGraceMs ?? LEASE_GRACE_MS
    this.origins = new OriginServers({ pages: this.originPages, ports: opts.ports, shown: (id, key) => this.servedAt(id, key), exists: (app) => opts.source?.exists?.(app) ?? true })
    this.remotes = new RemoteDocuments(opts.remote ?? null)
    for (const id of opts.linked?.read() ?? []) this.linked.set(id, { id, lease: { holder: null, orphanSince: Date.now() } })
    if (this.linked.size > 0) this.scheduleSweep()
    this.unsubscribeApps = opts.source?.onAppsChanged?.(() => this.closeGoneOrigins()) ?? null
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
    if (this.linked.delete(instanceId)) this.keepLinked()
    this.drop(instanceId)
  }

  hold(instanceIds: readonly string[], holder: number): string[] {
    const missing: string[] = []
    for (const id of instanceIds) {
      if (!INSTANCE_ID.test(id) && !(this.opts.linked && isRemoteInstance(id))) continue
      const inst = this.instances.get(id) ?? this.linked.get(id)
      if (!inst) missing.push(id)
      else if (inst.lease) inst.lease = { holder, orphanSince: null }
    }
    return missing
  }

  holderGone(holder: number, now = Date.now()): void {
    let orphaned = false
    for (const inst of this.leased()) {
      if (inst.lease?.holder !== holder) continue
      inst.lease = { holder: null, orphanSince: now }
      orphaned = true
    }
    if (orphaned) this.scheduleSweep()
  }

  openLinked(id: string, holder: number | null): void {
    if (holder === null && this.linked.has(id)) return
    this.linked.set(id, { id, lease: { holder, orphanSince: holder === null ? Date.now() : null } })
    this.keepLinked()
    if (holder === null) this.scheduleSweep()
  }

  oweLinkedClose(id: string): void {
    if (this.linked.has(id)) this.owe(id)
  }

  private owe(id: string): void {
    this.linked.set(id, { id, lease: { holder: null, orphanSince: Number.NEGATIVE_INFINITY } })
  }

  linkBack(machineId: string): void {
    void this.closeLinked([...this.linked.values()].flatMap(({ id, lease }) => (id.startsWith(`${machineId}.`) && lease.orphanSince === Number.NEGATIVE_INFINITY ? [id] : [])))
  }

  private async closeLinked(ids: readonly string[]): Promise<void> {
    const { linked } = this.opts
    if (!linked || ids.length === 0) return
    for (const id of ids) {
      this.linked.delete(id)
      this.closing.add(id)
    }
    await Promise.all(ids.map((id) => linked.close(id).catch(() => this.linked.has(id) || this.owe(id)).finally(() => this.closing.delete(id))))
    this.keepLinked()
  }

  private keepLinked(): void {
    if (!this.disposed) this.opts.linked?.write([...this.linked.keys(), ...this.closing])
  }

  private leased(): (Instance | Linked)[] {
    return [...this.instances.values(), ...this.linked.values()]
  }

  sweepUnclaimed(now = Date.now()): number {
    let closed = 0
    const linked: string[] = []
    for (const inst of this.leased()) {
      const since = inst.lease?.orphanSince
      if (since === null || since === undefined || now - since < this.leaseGraceMs) continue
      if (this.linked.has(inst.id)) {
        linked.push(inst.id)
        continue
      }
      this.drop(inst.id)
      closed++
    }
    void this.closeLinked(linked)
    if (closed > 0) this.log(`[agent-host] closed ${closed} mini app view${closed === 1 ? '' : 's'} no window claimed`)
    if (this.leased().some((i) => Number.isFinite(i.lease?.orphanSince))) this.scheduleSweep()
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
        this.log(`[agent-host] view ${v.uri} (${originKey(ref)}) not restored: ${(err as Error).message}`)
        continue
      }
      let lease = v.leased === true ? { holder: null, orphanSince: now } : null
      let home: HomeOpen | undefined
      if (v.home && typeof v.home.key === 'string' && RpcMethods['miniapps.openView'].params.shape.openKey.safeParse(v.home.key).success) {
        const outcome = RpcMethods['miniapps.openView'].result.safeParse(v.home.outcome)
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
    const remote = isRemoteInstance(p.instanceId)
    const inst = remote ? undefined : this.instances.get(p.instanceId)
    if (!remote && (!inst || !sameApp(inst.app, p.app))) fail('This mini app view is not open')
    if (!this.allowed.has(p.hostOrigin)) fail(`Mini app views cannot be shown from origin ${p.hostOrigin}`)
    const port = this.opts.hostPort()
    if (port === null) fail('The host is not listening yet')
    const shown = inst ? await this.localShown(inst, true) : await this.remotes.read(p.instanceId)
    if (!sameApp(shown.app, p.app)) fail('This mini app view is not open')
    const csp = buildViewCsp(shown.doc.csp)
    if (csp.dropped.length) {
      this.log(`[agent-host] view ${shown.uri} (${shown.key}): CSP entries not allowed: ${csp.dropped.join(', ')}`)
    }
    if (shown.mode === 'app') await this.origins.pageUrl(shown, p.instanceId)
    const { instanceId, hostOrigin } = p
    const address = this.pages.giveOnce(port, { instanceId, hostOrigin }, (page) => page.instanceId === instanceId && page.hostOrigin === hostOrigin)
    return {
      url: `${address}${viewPath(instanceId)}`,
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

  async readResource(app: MiniappRef, uri: string, instanceId?: string): Promise<unknown> {
    if (instanceId !== undefined) {
      const inst = this.instances.get(instanceId)
      if (!inst || !sameApp(inst.app, app)) fail('This mini app view is not open')
    }
    return this.source().readResource(app, uri)
  }

  async page(key: string, path: string): Promise<HttpResponse | null> {
    const page = this.pages.at(key)?.page
    return page && path === `/${viewPath(page.instanceId)}` ? this.proxyPage(page) : null
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.unsubscribeApps?.()
    if (this.sweepTimer) clearTimeout(this.sweepTimer)
    this.sweepTimer = null
    for (const id of [...this.instances.keys()]) this.drop(id)
    this.remotes.clear()
    await this.origins.dispose()
  }

  private drop(instanceId: string): void {
    this.pages.forget((page) => page.instanceId === instanceId)
    this.originPages.forget((page) => page === instanceId)
    const inst = this.instances.get(instanceId)
    if (!inst) return
    this.instances.delete(instanceId)
    inst.release?.()
    if (!this.disposed) this.closeGoneOrigins()
  }

  private closeGoneOrigins(): void {
    this.origins.closeGone(new Set([...this.instances.values()].map((i) => originKey(i.app))))
  }

  private source(): ViewSource {
    return this.opts.source ?? fail('Mini app views are unavailable: the mini app runtime is not running')
  }

  private originMode(app: MiniappRef): OriginMode {
    return this.opts.source?.originMode?.(app) === 'app' ? 'app' : 'opaque'
  }

  private async readDocument(inst: Instance): Promise<ViewDocument> {
    const doc = viewDocumentFromResource(await this.source().readResource(inst.app, inst.uri), inst.uri)
    const held = [...this.instances.values()].find((i) => i.doc?.html === doc.html)?.doc
    return (inst.doc = held ? { ...doc, html: held.html } : doc)
  }

  private async localShown(inst: Instance, fresh: boolean): Promise<ShownView> {
    const doc = fresh || !inst.doc ? await this.readDocument(inst) : inst.doc
    return { app: inst.app, uri: inst.uri, doc, mode: this.originMode(inst.app), key: originKey(inst.app), own: true }
  }

  private async servedView(instanceId: string): Promise<ShownView | null> {
    if (INSTANCE_ID.test(instanceId)) {
      const inst = this.instances.get(instanceId)
      return inst ? this.localShown(inst, false).catch(() => null) : null
    }
    return isRemoteInstance(instanceId) ? this.remotes.served(instanceId) : null
  }

  private async servedAt(instanceId: string, key: string): Promise<ShownView | null> {
    const inst = this.instances.get(instanceId)
    return inst && originKey(inst.app) !== key ? null : this.servedView(instanceId)
  }

  private async proxyPage({ instanceId, hostOrigin }: ViewPage): Promise<HttpResponse | null> {
    const shown = await this.servedView(instanceId)
    if (!shown) return null
    const { doc } = shown
    const allow = allowAttribute(doc.permissions)
    if (shown.mode === 'app') {
      const src = await this.origins.pageUrl(shown, instanceId)
      const appOrigin = new URL(src).origin
      return {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': buildProxyCsp(PROXY_SCRIPT_HASH, appOrigin) },
        body: proxyPageHtml({
          mode: 'app',
          hostOrigin,
          sandbox: SANDBOX_MINIAPP,
          allow,
          appOrigin,
          src,
        }),
      }
    }
    return {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': buildViewCsp(doc.csp).policy },
      body: proxyPageHtml({ mode: 'opaque', hostOrigin, sandbox: SANDBOX_OPAQUE, allow, html: withDragRelay(doc.html) }),
    }
  }
}
