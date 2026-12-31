import type { Plugin } from 'vite'

export const MAIN_URL = 'http://127.0.0.1:5174'

export const ownServer = (url: string) => ({ wait: { stdout: new RegExp(`${url}/`) }, timeout: 60_000 })

export function liveMarker(): Plugin {
  return {
    name: 'centralu-dev-live',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__centralu/checkout', (_req, res) => {
        res.setHeader('centralu-dev-live', '1')
        res.end()
      })
    },
  }
}
