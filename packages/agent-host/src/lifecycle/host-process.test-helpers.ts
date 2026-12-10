/**
 * The host's start and ending, run for real: `main.ts` started as the keeper and the window start
 * it, with a login shell of the test's own as the first child it spawns
 * (docs/runtime-lessons/who-starts-what.md ST16, docs/runtime-lessons/host-contract.md HO3, HO7); on Windows, which
 * asks no login shell, an agent CLI of the test's own that the host runs when asked which agents are installed.
 * These are the rules a unit test of one module cannot see, because they are about the order `main.ts` takes its steps in.
 * The harness of the host-process tests: a host started as the keeper and the window start it, ended after each test (`endHosts`).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { PROTOCOL_VERSION } from '@cc/protocol'
import { TEST_HOST_ENV } from '../updates/updates.test-helpers.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { fakeTool } from '../fake-exe.test-helpers.js'

export const ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
export const MAIN = 'packages/agent-host/src/main.ts'
export const posix = process.platform !== 'win32'

const started: ChildProcess[] = []
const dirs: string[] = []
/** Ends the hosts a test started, then removes its folders: each test file runs it after each test */
export async function endHosts(): Promise<void> {
  // Each host ends before its folder goes: Windows will not delete a folder a live process still has open
  for (const p of started.splice(0)) {
    if (p.exitCode !== null || p.signalCode !== null) continue
    const exited = new Promise((r) => p.once('exit', r))
    p.kill('SIGKILL')
    await exited
  }
  for (const d of dirs.splice(0)) await removeTree(d)
}

/**
 * A data folder, and a login shell that writes the environment it was given to `probe-env` and
 * answers the PATH probe with a folder of its own: the host's first child, spawned by the PATH step.
 *
 * Windows asks no login shell (PA6). Its PATH step adds the folders the tools' installers write to,
 * so one of them is made to exist (`%APPDATA%\npm`) for the step to have something to say.
 */
export function setup() {
  const dir = tempRoot('cc-lifecycle-')
  dirs.push(dir)
  const shell = join(dir, 'login-shell')
  const tools = join(dir, 'tools')
  writeFileSync(shell, `#!/bin/sh\nenv > "${join(dir, 'probe-env')}"\necho "__CC_PATH__:${tools}"\n`)
  chmodSync(shell, 0o755)
  const appData = join(dir, 'appdata')
  mkdirSync(join(appData, 'npm'), { recursive: true })
  return {
    dir,
    db: join(dir, 'store.db'),
    shell,
    appData,
    probeEnv: () => readFileSync(join(dir, 'probe-env'), 'utf8'),
    log: () => (existsSync(join(dir, 'host.log')) ? readFileSync(join(dir, 'host.log'), 'utf8') : ''),
  }
}

export function env(s: ReturnType<typeof setup>, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...withoutPath(process.env), PATH: process.env.PATH, CC_DATA_DIR: s.dir, SHELL: s.shell, APPDATA: s.appData, ...TEST_HOST_ENV, ...extra }
}

/**
 * The environment without its PATH, so one can be set: on Windows a copy of `process.env` keeps the
 * spelling Windows stored (`Path`), and a `PATH` added beside it makes two, of which the child sees
 * either.
 */
export function withoutPath(e: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(e).filter(([k]) => k.toUpperCase() !== 'PATH'))
}

/** Starts the host and resolves with its port once its ready line is out */
export function startHost(s: ReturnType<typeof setup>, args: string[], extra: Record<string, string> = {}) {
  const p = spawn(process.execPath, ['--import', 'tsx', MAIN, '--db', s.db, '--port', '0', ...args], {
    cwd: ROOT,
    env: env(s, extra),
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  started.push(p)
  let out = ''
  let err = ''
  p.stderr.on('data', (d: Buffer) => (err += String(d)))
  const exited = new Promise<number | null>((resolve) => p.once('exit', (code) => resolve(code)))
  const ready = new Promise<number>((resolve, reject) => {
    p.stdout.on('data', (d: Buffer) => {
      out += String(d)
      const line = out
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.includes('"ready":true') && l.endsWith('}'))
      if (line) resolve((JSON.parse(line) as { port: number }).port)
    })
    void exited.then((code) => reject(new Error(`the host exited (${code}) before its ready line:\n${err}`)))
  })
  return { p, ready, exited }
}

export const settle = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * An agent CLI on PATH (`fakeTool`) in `<dir>/bin` that writes the arguments and environment it was given to
 * `<dir>/cli-runs/<name>-<pid>.json` and answers `--version`.
 */
export function fakeCliOnPath(dir: string, name: string): string {
  const out = join(dir, 'cli-runs')
  mkdirSync(out, { recursive: true })
  return fakeTool(
    join(dir, 'bin'),
    name,
    `require('node:fs').writeFileSync(${JSON.stringify(join(out, name))} + '-' + process.pid + '.json', JSON.stringify({ argv: process.argv.slice(2), env: process.env }))\nconsole.log('1.0.0')\n`,
  )
}

/** Asks a running host one RPC over its WebSocket, as a window does */
export async function rpc(port: number, token: string, method: string, params: unknown): Promise<unknown> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  try {
    return await new Promise((resolve, reject) => {
      ws.on('error', reject)
      ws.on('open', () => ws.send(JSON.stringify({ kind: 'hello', token, protocolVersion: PROTOCOL_VERSION })))
      ws.on('message', (raw: Buffer) => {
        const msg = JSON.parse(String(raw)) as { kind: string; id?: string; ok?: boolean; result?: unknown; error?: unknown }
        if (msg.kind === 'hello_ok') ws.send(JSON.stringify({ kind: 'rpc', id: '1', method, params }))
        else if (msg.kind === 'res' && msg.id === '1') {
          if (msg.ok) resolve(msg.result)
          else reject(new Error(JSON.stringify(msg.error)))
        }
      })
    })
  } finally {
    ws.close()
  }
}

/** What a hello with `token` gets: `hello_ok`, or the close code it was refused with */
export function hello(port: number, token: string): Promise<string> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  return new Promise((resolve, reject) => {
    ws.on('error', reject)
    ws.on('open', () => ws.send(JSON.stringify({ kind: 'hello', token, protocolVersion: PROTOCOL_VERSION })))
    ws.on('message', (raw: Buffer) => {
      if ((JSON.parse(String(raw)) as { kind: string }).kind === 'hello_ok') resolve('hello_ok')
      ws.close()
    })
    ws.on('close', (code) => resolve(`closed ${code}`))
  })
}

/** A stop that never reaches the host is a failure in seconds, not the runner's timeout */
export const exitsSoon = (h: { exited: Promise<number | null> }) => Promise.race([h.exited, settle(30_000 * SLOW).then(() => 'still running')])
