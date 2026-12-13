import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'

export const HOST_PROTOCOL = 2

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function waitFor(fn, timeoutMs, stepMs = 100) {
  const end = Date.now() + timeoutMs
  for (;;) {
    let v
    try {
      v = await fn()
    } catch {
      v = undefined
    }
    if (v) return v
    if (Date.now() > end) return undefined
    await sleep(stepMs)
  }
}

export function alive(pid) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

export function request(sock, body, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const c = createConnection(sock)
    let buf = ''
    const timer = setTimeout(() => {
      c.destroy()
      reject(new Error('timeout'))
    }, timeoutMs)
    c.on('connect', () => c.write(`${JSON.stringify(body)}\n`))
    c.on('data', (d) => {
      buf += d
      const lines = buf.split('\n')
      for (const l of lines.slice(0, -1)) {
        const v = JSON.parse(l)
        clearTimeout(timer)
        c.end()
        return resolve(v)
      }
      buf = lines.at(-1)
    })
    c.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
  })
}

export function attachHere(sock, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const c = createConnection(sock)
    const timer = setTimeout(() => {
      c.destroy()
      reject(new Error('no view after attaching'))
    }, timeoutMs)
    c.on('connect', () => c.write(`${JSON.stringify({ op: 'attach', protocol: 1 })}
`))
    c.once('data', () => {
      clearTimeout(timer)
      resolve(c)
    })
    c.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
  })
}

export const status = (sock) => request(sock, { op: 'status' }).then((r) => r.view)

export const heldChildren = (data) => request(join(data, 'keeper.sock'), { op: 'children' }).then((r) => r.children ?? [])

function processTable() {
  const r = spawnSync('ps', ['-axo', 'pid=,ppid=,pgid='], { encoding: 'utf8' })
  return (r.stdout ?? '')
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter((cols) => cols.length === 3 && cols.every(Number.isInteger))
    .map(([pid, ppid, pgid]) => ({ pid, ppid, pgid }))
}

export function familyOf(roots) {
  const rows = processTable()
  const leaders = new Set(roots.filter((pid) => Number.isInteger(pid) && pid > 1))
  const family = new Set(rows.filter((r) => leaders.has(r.pid)).map((r) => r.pid))
  for (let grew = true; grew; ) {
    grew = false
    for (const r of rows) {
      if (family.has(r.pid)) continue
      if (family.has(r.ppid) || leaders.has(r.pgid) || family.has(r.pgid)) {
        family.add(r.pid)
        grew = true
      }
    }
  }
  family.delete(process.pid)
  family.delete(process.ppid)
  return [...family]
}

export function killFamily(roots) {
  let n = 0
  for (const pid of familyOf(roots)) {
    try {
      process.kill(pid, 'SIGKILL')
      n++
    } catch {}
  }
  return n
}

export function cleanupOnExit(cleanup, log) {
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
    ['SIGHUP', 129],
  ]) {
    process.on(signal, () => {
      log(`\n${signal}: stopping everything this script started`)
      cleanup()
      process.exit(code)
    })
  }
  process.on('uncaughtException', (e) => {
    log(`\nerror: ${e?.stack ?? e}`)
    cleanup(true)
    process.exit(1)
  })
}

export function once(fn) {
  let done = false
  return (threw = false) => {
    if (done) return
    done = true
    fn(threw)
  }
}

export function printLogTails(dirs, log, lines = 40) {
  for (const dir of dirs) {
    for (const name of ['keeper.log', 'host.log']) {
      const file = join(dir, name)
      if (!existsSync(file)) continue
      const tail = readFileSync(file, 'utf8').trimEnd().split('\n').slice(-lines)
      log(`\n--- last ${tail.length} lines of ${file}`)
      for (const l of tail) log(`  | ${l}`)
    }
  }
}

export async function hostClient(port, token, helloMs = 8000) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  const pending = new Map()
  const events = []
  const frames = []
  let closed = false
  let next = 1
  let onClose
  const closedAt = new Promise((r) => (onClose = r))
  const hello = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no hello_ok')), helloMs)
    ws.onopen = () => ws.send(JSON.stringify({ kind: 'hello', token, protocolVersion: HOST_PROTOCOL }))
    ws.onmessage = (e) => {
      const f = JSON.parse(String(e.data))
      if (f.kind === 'hello_ok') {
        clearTimeout(timer)
        resolve(f)
      } else if (f.kind === 'res' && pending.has(f.id)) {
        const p = pending.get(f.id)
        pending.delete(f.id)
        f.ok ? p.resolve(f.result) : p.reject(Object.assign(new Error(f.error?.message ?? 'rpc failed'), { retryable: f.error?.retryable }))
      } else if (f.kind === 'event') events.push(f.event)
      else if (f.kind === 'term') frames.push(f)
    }
    ws.onerror = () => {
      clearTimeout(timer)
      reject(new Error('websocket error'))
    }
  })
  ws.onclose = () => {
    closed = true
    for (const p of pending.values()) p.reject(new Error('the host closed the connection'))
    pending.clear()
    onClose(Date.now())
  }
  return {
    hello,
    events,
    frames,
    closedAt,
    get closed() {
      return closed
    },
    open: () => ws.readyState === WebSocket.OPEN,
    screen: (terminalId) => frames.filter((f) => f.terminalId === terminalId).map((f) => f.data).join(''),
    call: (method, params, ms = 20_000) =>
      new Promise((resolve, reject) => {
        const id = String(next++)
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`${method} timed out`))
        }, ms)
        pending.set(id, {
          resolve: (v) => (clearTimeout(timer), resolve(v)),
          reject: (e) => (clearTimeout(timer), reject(e)),
        })
        if (ws.readyState !== WebSocket.OPEN) return pending.get(id).reject(new Error('the host is gone'))
        ws.send(JSON.stringify({ kind: 'rpc', id, method, params }))
      }),
    close: () => ws.close(),
  }
}
