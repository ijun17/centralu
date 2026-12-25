import type { Server } from 'node:http'
import { appKeyOf } from '@cc/protocol'
import { rpcError } from '../../kernel/rpc-error.js'
import { createHttpHandler, type HttpResponse } from '../../transport/http.js'
import type { PageAddresses } from '../../transport/page-addresses.js'
import type { MiniappRef } from '../rules/ref.js'
import { buildViewCsp } from './csp.js'
import { withDragRelay } from './drag-relay.js'
import type { OriginPorts } from './origin-ports.js'
import type { ViewDocument } from './view-document.js'

export type OriginMode = 'opaque' | 'app'

export type ShownView = { app: MiniappRef; uri: string; doc: ViewDocument; mode: OriginMode; key: string; own: boolean }

type Origin = { app: MiniappRef | null; pending: Promise<{ port: number; server: Server }> }

export type OriginServersDeps = {
  readonly pages: PageAddresses<string>
  readonly ports: OriginPorts
  shown(instanceId: string, key: string): Promise<ShownView | null>
  exists(app: MiniappRef): boolean
}

export const originKey = (app: MiniappRef): string => appKeyOf(app.projectId, app.appId)

const originPath = (instanceId: string): string => `views/${instanceId}/view`

export class OriginServers {
  private readonly origins = new Map<string, Origin>()
  private readonly closing = new Map<string, Promise<void>>()
  private disposed = false

  constructor(private readonly deps: OriginServersDeps) {}

  async pageUrl(shown: ShownView, instanceId: string): Promise<string> {
    const { port } = await this.serverOf(shown)
    const address = this.deps.pages.giveOnce(port, instanceId, (page) => page === instanceId)
    return `${address}${originPath(instanceId)}`
  }

  closeGone(open: ReadonlySet<string>): void {
    for (const [key, origin] of this.origins) {
      if (origin.app && !this.deps.exists(origin.app) && !open.has(key)) this.close(key)
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    for (const key of [...this.origins.keys()]) this.close(key)
    await Promise.all(this.closing.values())
  }

  private close(key: string): void {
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
    this.closing.set(key, closing)
    void closing.then(() => {
      if (this.closing.get(key) === closing) this.closing.delete(key)
    })
  }

  private serverOf(shown: ShownView): Origin['pending'] {
    if (this.disposed) throw rpcError('The host is shutting down')
    const key = shown.key
    const known = this.origins.get(key)
    if (known) return known.pending
    const handler = createHttpHandler({ page: (address, path) => this.page(key, address, path) })
    const closing = this.closing.get(key) ?? Promise.resolve()
    const pending = closing.then(() => this.deps.ports.serve(key, handler))
    const origin: Origin = { app: shown.own ? { ...shown.app } : null, pending }
    pending.catch(() => {
      if (this.origins.get(key) === origin) this.origins.delete(key)
    })
    this.origins.set(key, origin)
    return pending
  }

  private async page(key: string, address: string, path: string): Promise<HttpResponse | null> {
    const instanceId = this.deps.pages.at(address)?.page
    if (instanceId === undefined || path !== `/${originPath(instanceId)}`) return null
    const shown = await this.deps.shown(instanceId, key)
    if (!shown || shown.key !== key) return null
    return {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': buildViewCsp(shown.doc.csp).policy },
      body: withDragRelay(shown.doc.html),
    }
  }
}
