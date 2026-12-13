import { createServer } from 'node:net'
import { runCaptured } from './serve-util.mjs'
import { detachHow, windowsTool } from './serve-windows.mjs'

export const DEFAULT_SERVE_PORT = 17175

export const SERVE_PORT_TRIES = 20

export async function chooseServePort({ asked, recorded, taken }) {
  if (asked !== null && asked !== undefined) return { port: asked, from: null }
  const first = recorded ?? DEFAULT_SERVE_PORT
  for (let p = first; p < first + SERVE_PORT_TRIES && p <= 65535; p++) {
    if (p !== first && p >= 20000) break
    if (!(await taken(p))) return { port: p, from: p === first ? null : first }
  }
  return null
}

export function listensHere(port) {
  return new Promise((resolve) => {
    const srv = createServer()
    srv.once('error', (e) => resolve(e?.code === 'EADDRINUSE' || e?.code === 'EACCES'))
    srv.listen({ host: '127.0.0.1', port, exclusive: true }, () => srv.close(() => resolve(false)))
  })
}

export function parseNetstatListening(text) {
  const ports = new Set()
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*TCP\s+(?:127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d+)\s+(?:0\.0\.0\.0:0|\[::\]:0)\s/i.exec(line)
    if (m) ports.add(Number(m[1]))
  }
  return ports
}

export async function windowsListening(env, platform) {
  if (detachHow(platform, env) !== 'wsl') return new Set()
  const netstat = windowsTool('wsl', env, ['System32', 'netstat.exe'])
  if (!netstat) return new Set()
  const r = await runCaptured(netstat, ['-an', '-p', 'TCP'], env)
  return r.code === 0 ? parseNetstatListening(r.stdout) : new Set()
}
