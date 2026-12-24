import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HOST_PROTOCOL, killFamily, once, printLogTails, status, waitFor } from './keeper-test-processes.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const TARGET = process.env.KEEPER_TARGET_DIR || '/tmp/centralu-keeper-target'

const BIN = join(TARGET, 'debug', 'centralu-keeper')

const HOST_SRC = join(ROOT, 'apps/desktop/src-tauri/resources/host')

const FAKE_BUNDLE = '/tmp/centralu-keeper-test/Centralu.app'

const started = new Set()

const tempDirs = []

const failedDirs = new Set()

let currentData = null

let failures = 0

function log(msg) {
  process.stdout.write(`${msg}\n`)
}

function check(cond, what, detail = '') {
  if (cond) log(`  ok   ${what}`)
  else {
    failures++
    if (currentData) failedDirs.add(currentData)
    log(`  FAIL ${what}${detail ? `\n       ${detail}` : ''}`)
  }
  return cond
}

function hostsFor(data) {
  const out = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
  return out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.includes(`${data}/store.db`) && l.includes('main.mjs'))
    .map((l) => ({ pid: Number(l.split(/\s+/, 1)[0]), command: l.replace(/^\d+\s+/, '') }))
}

function startKeeper(data, { env = {}, hostSource = HOST_SRC, bin = BIN } = {}) {
  const logFd = openSync(join(data, 'keeper.log'), 'a')
  const child = spawn(
    bin,
    ['--data-dir', data, '--host-source', hostSource, '--bundle-path', FAKE_BUNDLE, '--app-version', '0.0.0-test'],
    {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      env: { ...process.env, CC_DATA_DIR: data, ...env },
    },
  )
  started.add(child.pid)
  const exited = new Promise((r) => child.on('exit', (code) => r(code)))
  return { pid: child.pid, exited, stdio: child.stdio }
}

function attachClient(sock, build, onLine = () => {}) {
  const code = `
    const c = require('node:net').createConnection(${JSON.stringify(sock)})
    c.on('connect', () => c.write(JSON.stringify({ op: 'attach', protocol: 1, build: ${JSON.stringify(build)} }) + '\\n'))
    c.on('data', (d) => process.stdout.write(d))
    c.on('close', () => process.exit(0))
    setInterval(() => {}, 1 << 30)
  `
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] })
  started.add(child.pid)
  let buf = ''
  const lines = []
  child.stdout.on('data', (d) => {
    buf += d
    let nl
    while ((nl = buf.indexOf('\n')) >= 0) {
      lines.push(JSON.parse(buf.slice(0, nl)))
      onLine(lines.at(-1))
      buf = buf.slice(nl + 1)
    }
  })
  return {
    pid: child.pid,
    lines,
    first: () => waitFor(() => lines[0], 10_000),
    kill: () => {
      try {
        process.kill(child.pid, 'SIGKILL')
      } catch {}
    },
  }
}

async function helloOk(port, token) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no hello_ok')), 8000)
      ws.onopen = () => ws.send(JSON.stringify({ kind: 'hello', token, protocolVersion: HOST_PROTOCOL }))
      ws.onmessage = (e) => {
        const f = JSON.parse(String(e.data))
        if (f.kind === 'hello_ok') {
          clearTimeout(timer)
          resolve(f)
        }
      }
      ws.onerror = () => {
        clearTimeout(timer)
        reject(new Error('websocket error'))
      }
    })
  } finally {
    ws.close()
  }
}

function buildKeeper() {
  log('bundling the host (pnpm bundle:host)')
  execFileSync('pnpm', ['bundle:host'], { cwd: ROOT, stdio: 'inherit' })
  log(`building the binary (cargo build, CARGO_TARGET_DIR=${TARGET})`)
  const r = spawnSync('cargo', ['build', '--manifest-path', join(ROOT, 'apps/desktop/src-tauri/Cargo.toml')], {
    stdio: 'inherit',
    env: { ...process.env, CARGO_TARGET_DIR: TARGET },
  })
  if (r.status !== 0) throw new Error('cargo build failed')
}

async function readyView(sock, notPid) {
  let gaveUp = false
  const view = await waitFor(async () => {
    const v = await status(sock)
    if (v?.status?.state === 'failed') return (gaveUp = true)
    return v?.status?.state === 'ready' && v.hostPid && v.hostPid !== notPid && v
  }, 60_000, 250)
  return gaveUp ? undefined : view
}

const session = async (host, id) => (await host.call('sessions.list', {})).find((s) => s.id === id)
const transcript = async (host, id) => JSON.stringify(await host.call('messages.load', { sessionId: id, limit: 400 }))
async function recordedOnce(host, id) {
  const rows = await host.call('messages.load', { sessionId: id, limit: 400 })
  const ids = (kind) => rows.filter((r) => r.kind === kind).map((r) => r.payload?.callId)
  const calls = ids('tool_call')
  const results = ids('tool_result')
  const unique = (a) => new Set(a).size === a.length
  return { ok: unique(calls) && unique(results) && calls.length === results.length && calls.length > 0, calls: calls.length, results: results.length }
}
const toolResults = (host, id) => host.events.filter((e) => e.type === 'tool_result' && e.sessionId === id).length

const STEPS = (n) =>
  `Run these ${n} shell commands one at a time, each as its own separate tool call, waiting for each to finish before starting the next: ` +
  Array.from({ length: n }, (_, i) => `\`sleep 4; echo step${i + 1}\``).join(', ') +
  '. Do not combine them. After the last one, reply with exactly DONE.'

function newData() {
  const d = mkdtempSync('/tmp/ck-')
  tempDirs.push(d)
  currentData = d
  return d
}

const bundleInfo = () => JSON.parse(readFileSync(join(HOST_SRC, 'bundle-info.json'), 'utf8'))

const keyOf = (commit, builtAt) =>
  commit === 'unknown' || commit.endsWith('-dirty') ? `${commit}-${(builtAt ?? '').replace(/\D/g, '') || 'nostamp'}` : commit

const ready = (v) => v?.status?.state === 'ready'

const cleanup = once((threw) => {
  if (threw && currentData) failedDirs.add(currentData)
  printLogTails([...failedDirs], log)
  const hosts = tempDirs.flatMap((d) => (existsSync(d) ? hostsFor(d).map((h) => h.pid) : []))
  killFamily([...started, ...hosts])
  for (const d of tempDirs) rmSync(d, { recursive: true, force: true })
})

function countFailure() {
  failures++
}

export { ROOT, TARGET, BIN, HOST_SRC, FAKE_BUNDLE, started, tempDirs, failures, log, check, hostsFor, startKeeper, attachClient, helloOk, buildKeeper, readyView, session, transcript, recordedOnce, toolResults, STEPS, newData, bundleInfo, keyOf, ready, cleanup, countFailure }
