import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url))
const HOST_PROTOCOL = 2

export const SCRIPT_HOST_ARGS = ['--without-user-settings']
export const SCRIPT_HOST_ENV = { CC_UPDATES_OFFLINE: '1' }

export function startHost({ db, env } = {}) {
  const token = randomBytes(16).toString('hex')
  const ownData = env?.CC_DATA_DIR ? null : mkdtempSync(join(tmpdir(), 'cc-script-host-'))
  const host = spawn(process.execPath, ['--import', 'tsx', MAIN, ...SCRIPT_HOST_ARGS, '--port', '0', '--token', token, ...(db ? ['--db', db] : ['--memory'])], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, ...SCRIPT_HOST_ENV, ...env, ...(ownData ? { CC_DATA_DIR: ownData } : {}) },
  })
  if (ownData) host.once('exit', () => removeTemp(ownData))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => (host.kill(), reject(new Error('host startup timeout'))), 60_000)
    host.on('exit', (code) => (clearTimeout(timer), reject(new Error(`host exited before ready (${code})`))))
    host.stdout.on('data', (d) => {
      for (const line of String(d).split('\n')) {
        try {
          const j = JSON.parse(line)
          if (j.ready) (clearTimeout(timer), resolve({ host, port: j.port, token }))
        } catch {}
      }
    })
  })
}

export function connect({ port, token }, { timeoutMs = 240_000, onEvent } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  const pending = new Map()
  const events = []
  const waiters = []
  let id = 0
  const client = {
    ws,
    events,
    call: (method, params) =>
      new Promise((resolve, reject) => {
        const rid = String(++id)
        const timer = setTimeout(() => (pending.delete(rid), reject(new Error(`${method} timeout`))), timeoutMs)
        pending.set(rid, { resolve: (v) => (clearTimeout(timer), resolve(v)), reject: (e) => (clearTimeout(timer), reject(e)) })
        ws.send(JSON.stringify({ kind: 'rpc', id: rid, method, params }))
      }),
    next: (pred, what, ms = 240_000, from = 0) =>
      new Promise((resolve, reject) => {
        const seen = events.slice(from).find(pred)
        if (seen) return resolve(seen)
        const timer = setTimeout(() => reject(new Error(`no ${what} in ${ms} ms`)), ms)
        waiters.push({ pred, resolve: (e) => (clearTimeout(timer), resolve(e)) })
      }),
    async turn(sessionId, text, ms = 180_000) {
      const from = events.length
      await client.call('agents.send', { sessionId, text })
      await client.next((e) => e.sessionId === sessionId && e.type === 'turn_complete', 'turn end', ms, from).catch(() => {})
      return events.slice(from).filter((e) => e.sessionId === sessionId)
    },
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no hello_ok')), 10_000)
    ws.on('error', reject)
    ws.on('open', () => ws.send(JSON.stringify({ kind: 'hello', token, protocolVersion: HOST_PROTOCOL })))
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw))
      if (m.kind === 'hello_ok') (clearTimeout(timer), resolve(client))
      else if (m.kind === 'res') {
        const p = pending.get(m.id)
        pending.delete(m.id)
        if (p) m.ok ? p.resolve(m.result) : p.reject(new Error(m.error?.message ?? 'rpc failure'))
      } else if (m.kind === 'event') {
        events.push(m.event)
        for (const w of [...waiters]) if (w.pred(m.event)) (waiters.splice(waiters.indexOf(w), 1), w.resolve(m.event))
        onEvent?.(m.event)
      }
    })
  })
}

export function removeTemp(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 7, retryDelay: 500 })
  } catch (e) {
    console.warn(`temp folder left behind (${e.code}): ${dir}`)
  }
}

export const hostExit = (host) => new Promise((r) => (host.exitCode !== null || host.signalCode !== null ? r() : host.once('exit', r)))

export async function openHost(opts = {}) {
  const started = await startHost(opts)
  try {
    const client = await connect(started, opts)
    const { host } = started
    return Object.assign(client, {
      host,
      port: started.port,
      async stop() {
        client.ws.close()
        if (host.exitCode !== null || host.signalCode !== null) return
        const exited = hostExit(host)
        host.kill()
        await exited
      },
    })
  } catch (e) {
    started.host.kill()
    throw e
  }
}
