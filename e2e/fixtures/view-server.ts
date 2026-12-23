import { randomBytes } from 'node:crypto'
import { OriginPorts, type PortBook } from '../../packages/agent-host/src/miniapps/views/origin-ports.js'
import { ViewHost, type ViewSource } from '../../packages/agent-host/src/miniapps/views/view-host.js'
import { HostServer } from '../../packages/agent-host/src/transport/server.js'

export type ViewServer = { views: ViewHost; port: number; close(): Promise<void> }

const UI_ORIGINS = ['http://127.0.0.1:5174', 'http://localhost:5174']

export async function startViewServer(source: ViewSource): Promise<ViewServer> {
  const secret = randomBytes(32).toString('base64url')
  let port: number | null = null
  let book: PortBook | null = null
  const views = new ViewHost({
    secret,
    allowedOrigins: UI_ORIGINS,
    source,
    ports: new OriginPorts({ load: () => book, save: (b) => void (book = structuredClone(b)) }, { log: () => {} }),
    hostPort: () => port,
    log: () => {},
  })
  const server = new HostServer({ rights: new Map(), port: 0, token: 'e2e-token', onRpc: async () => ({}), http: { secret, routes: views.routes } })
  port = await server.listen()
  return {
    views,
    port,
    close: async () => {
      await views.dispose()
      await server.close()
    },
  }
}
