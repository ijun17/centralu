import { spawn } from 'node:child_process'
import { openSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { onShellExit } from './shell-exit.mjs'

const require = createRequire(import.meta.url)
let pty

const ptys = new Map()
const killed = new Set()

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function spawnPty(m) {
  const opts = { name: 'xterm-256color', cols: m.cols, rows: m.rows, cwd: m.cwd, env: m.env }
  try {
    return pty.spawn(m.file, m.args, { ...opts, useConptyDll: true })
  } catch (err) {
    if (!/conpty\.dll/i.test(err.message)) throw err
    process.stderr.write(`[pty-broker] ${err.message}; using the console of Windows instead\n`)
    return pty.spawn(m.file, m.args, opts)
  }
}

function open(url, start) {
  if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return
  try {
    const child = start('rundll32', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', () => {})
    child.unref()
  } catch {}
}

function runPastHost(m, start) {
  const spec = JSON.stringify({ command: m.command, args: m.args, out: m.out, err: m.err })
  const child = start(process.execPath, [fileURLToPath(import.meta.url), 'run', spec], { cwd: m.cwd, env: m.env, detached: true, stdio: 'ignore', windowsHide: true })
  child.on('error', (err) => send({ ev: 'error', id: m.id, message: err.message }))
  child.on('exit', (code) => send({ ev: 'exit', id: m.id, exitCode: code ?? 1, signal: null }))
  if (child.pid !== undefined) send({ ev: 'spawned', id: m.id, pid: child.pid })
}

function carry({ command, args, out, err }) {
  const fds = [out, err].map((path) => openSync(path, 'w', 0o600))
  const notStarted = (e) => {
    writeFileSync(fds[1], e.message)
    process.exit(127)
  }
  try {
    const child = spawn(command, args, { stdio: ['ignore', ...fds], windowsHide: true })
    child.on('error', notStarted)
    child.on('exit', (code) => process.exit(code ?? 1))
  } catch (e) {
    notStarted(e)
  }
}

export function handle(m, start = spawn) {
  if (m.op === 'open') return open(m.url, start)
  if (m.op === 'run') return runPastHost(m, start)
  if (m.op === 'spawn') {
    let p
    try {
      p = spawnPty(m)
    } catch (err) {
      return send({ ev: 'error', id: m.id, message: err.message })
    }
    ptys.set(m.id, p)
    send({ ev: 'spawned', id: m.id, pid: p.pid })
    p.onData((data) => send({ ev: 'data', id: m.id, data }))
    onShellExit(p, ({ exitCode, signal, left }) => {
      if (!left) ptys.delete(m.id)
      send({ ev: 'exit', id: m.id, exitCode, signal: signal ?? null, left })
    })
    p.onExit(() => ptys.delete(m.id))
    if (killed.delete(m.id)) p.kill()
    return
  }
  const p = ptys.get(m.id)
  if (m.op === 'kill') {
    if (p) p.kill()
    else killed.add(m.id)
    return
  }
  if (!p) return
  try {
    if (m.op === 'write') p.write(m.data)
    else if (m.op === 'resize') p.resize(m.cols, m.rows)
  } catch {}
}

function main() {
  pty = require('node-pty')
  const lines = createInterface({ input: process.stdin })
  lines.on('line', (line) => {
    let m
    try {
      m = JSON.parse(line)
    } catch {
      return
    }
    handle(m)
  })
  lines.on('close', () => process.exit(0))
  send({ ev: 'ready' })
}

if (process.argv[2] === 'run') carry(JSON.parse(process.argv[3]))
else if (!globalThis.__ccPtyBrokerImported) main()
