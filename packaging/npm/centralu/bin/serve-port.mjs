import { createServer } from 'node:net'

export const DEFAULT_SERVE_PORT = 17175

export function listensHere(port) {
  return new Promise((resolve) => {
    const srv = createServer()
    srv.once('error', (e) => resolve(e?.code === 'EADDRINUSE' || e?.code === 'EACCES'))
    srv.listen({ host: '127.0.0.1', port, exclusive: true }, () => srv.close(() => resolve(false)))
  })
}
