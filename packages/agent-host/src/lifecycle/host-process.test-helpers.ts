import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { connect, createServer, type AddressInfo } from 'node:net'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { PROTOCOL_VERSION, type NormalizedEvent } from '@cc/protocol'
import { TEST_HOST_ENV } from '../updates/updates.test-helpers.js'
import { eventually, SLOW } from '../../../../tooling/test-timing.js'
import { endAll, fromSource, startHostProcess, type HostProcess } from '../../../../tooling/host-process.test-helpers.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { fakeTool } from '../fake-exe.test-helpers.js'

export const ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const MAIN = 'packages/agent-host/src/main.ts'
export const posix = process.platform !== 'win32'

const started: HostProcess[] = []
const dirs: string[] = []
export async function endHosts(): Promise<void> {
  try {
    await endAll(started)
  } finally {
    for (const d of dirs.splice(0)) await removeTree(d)
  }
}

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

export function env(s: ReturnType<typeof setup>, extra: Record<string, string> = {}) {
  return { ...withoutPath(process.env), PATH: process.env.PATH, CC_DATA_DIR: s.dir, SHELL: s.shell, APPDATA: s.appData, ...TEST_HOST_ENV, ...extra }
}

export function withoutPath(e: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(e).filter(([k]) => k.toUpperCase() !== 'PATH'))
}

export function startHost(s: ReturnType<typeof setup>, args: string[], extra: Record<string, string> = {}, preload: string[] = []) {
  const host = startHostProcess({ args: ['--db', s.db, '--port', '0', ...args], env: env(s, extra), node: [...preload, ...fromSource()] })
  started.push(host)
  return { p: host.child, ready: host.ready, exited: host.exited }
}

export function refusedHost(s: ReturnType<typeof setup>, args: string[], extra: Record<string, string> = {}, o: { preload?: string[]; input?: string } = {}) {
  return spawnSync(process.execPath, [...(o.preload ?? []), '--import', 'tsx', MAIN, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 60_000, env: env(s, extra), input: o.input })
}

export const settle = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function fakeCliOnPath(dir: string, name: string): string {
  const out = join(dir, 'cli-runs')
  mkdirSync(out, { recursive: true })
  return fakeTool(
    join(dir, 'bin'),
    name,
    `require('node:fs').writeFileSync(${JSON.stringify(join(out, name))} + '-' + process.pid + '.json', JSON.stringify({ argv: process.argv.slice(2), env: process.env }))\nconsole.log('1.0.0')\n`,
  )
}

export async function rpc(port: number, token: string, method: string, params: unknown, shows: string[] = []): Promise<unknown> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  try {
    return await new Promise((resolve, reject) => {
      ws.on('error', reject)
      ws.on('open', () => ws.send(JSON.stringify({ kind: 'hello', token, protocolVersion: PROTOCOL_VERSION, shows })))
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

export const exitsSoon = (h: { exited: Promise<number | null> }) => Promise.race([h.exited, settle(30_000 * SLOW).then(() => 'still running')])

export async function enterHost(port: number, token: string, more: object = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  const frames: { kind: string; id?: string; ok?: boolean; result?: unknown; error?: { message: string }; event?: NormalizedEvent }[] = []
  const closed = new Promise<string>((resolve) => ws.on('close', (code, why) => resolve(`${code} ${String(why)}`)))
  ws.on('message', (raw: Buffer) => frames.push(JSON.parse(String(raw))))
  await new Promise((resolve) => ws.on('open', resolve))
  ws.send(JSON.stringify({ kind: 'hello', token, protocolVersion: PROTOCOL_VERSION, ...more }))
  let calls = 0
  const call = async <T,>(method: string, params: unknown = {}): Promise<T> => {
    const id = `c${++calls}`
    ws.send(JSON.stringify({ kind: 'rpc', id, method, params }))
    await eventually(() => frames.some((f) => f.id === id))
    const answer = frames.find((f) => f.id === id)!
    if (!answer.ok) throw new Error(answer.error!.message)
    return answer.result as T
  }
  return { ws, frames, call, closed }
}

export async function cuttableWay(port: number) {
  const ends = new Set<() => void>()
  const server = createServer((from) => {
    const to = connect(port, '127.0.0.1')
    for (const [a, b] of [[from, to], [to, from]] as const) a.on('error', () => {}).on('close', () => b.destroy()).pipe(b)
    ends.add(() => from.destroy())
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const cut = () => ends.forEach((end) => end())
  return { port: (server.address() as AddressInfo).port, cut, close: () => (cut(), server.close()) }
}

export const programsDoc = () => readFileSync(new URL('../../../../docs/programs.md', import.meta.url), 'utf8')

export function startDocumentedProgram(dir: string, key: string, session: string) {
  const file = join(dir, 'program.mjs')
  writeFileSync(file, /```js\n([\s\S]*?)```/.exec(programsDoc())![1]!)
  const child = spawn(process.execPath, [file, session], { env: { ...process.env, CC_DATA_DIR: dir, CENTRALU_KEY: key }, stdio: 'pipe' })
  const said: string[] = []
  for (const out of [child.stdout, child.stderr]) createInterface({ input: out }).on('line', (line) => said.push(line))
  const ended = new Promise<number | null>((resolve) => child.once('exit', resolve))
  return { said, ended, type: (text: string) => child.stdin.write(`${text}\n`), end: () => (child.kill(), ended) }
}
