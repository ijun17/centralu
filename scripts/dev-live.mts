import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import net from 'node:net'
import { constants as osConstants, homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from './is-main.mjs'
import { readFileSync } from 'node:fs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const WEB = join(ROOT, 'apps/web')

export const DEFAULT_PORT = 5173
const STATUS_TIMEOUT_MS = 2_000

export class LiveError extends Error {}

type Env = Record<string, string | undefined>

export function dataDir(env: Env = process.env, home: string = homedir()): string {
  const set = env.CC_DATA_DIR
  if (set && set.trim() !== '') return set
  return join(home, env.CC_DEV === '1' ? '.centralu-dev' : '.centralu')
}

export function keeperSocketPath(env: Env = process.env, home: string = homedir()): string {
  return join(dataDir(env, home), 'keeper.sock')
}

export type HostDoor = { port: number; token: string; rights: 'full' | 'limited' | null }

function ask(sock: string, request: unknown, timeoutMs: number): Promise<unknown> {
  return new Promise((done, fail) => {
    const conn = net.connect(sock)
    let buf = ''
    const timer = setTimeout(() => finish(new LiveError('The keeper did not answer in time; it may be updating. Try again in a moment.')), timeoutMs)
    const finish = (result: unknown) => {
      clearTimeout(timer)
      conn.destroy()
      if (result instanceof Error) fail(result)
      else done(result)
    }
    conn.on('connect', () => conn.write(`${JSON.stringify(request)}\n`))
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      const end = buf.indexOf('\n')
      if (end < 0) return
      try {
        finish(JSON.parse(buf.slice(0, end)))
      } catch {
        finish(new LiveError('The keeper answered with something that is not JSON.'))
      }
    })
    conn.on('end', () => finish(new LiveError('The keeper closed the connection without an answer.')))
    conn.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') finish(new LiveError(`No Centralu app is running: no keeper socket at ${sock}. Start the app, or point CC_DATA_DIR at its data folder.`))
      else if (e.code === 'ECONNREFUSED') finish(new LiveError(`No Centralu app is running: nothing answers on ${sock} (a leftover socket). Start the app.`))
      else finish(new LiveError(`Cannot reach the keeper at ${sock}: ${e.message}`))
    })
  })
}

export async function readHostDoor(env: Env = process.env, opts: { platform?: string; home?: string; timeoutMs?: number } = {}): Promise<HostDoor> {
  if ((opts.platform ?? process.platform) === 'win32') {
    throw new LiveError('Windows has no keeper (the app runs the host directly), so there is no running host to read here. Start one with `pnpm host` and see CONTRIBUTING.')
  }
  const sock = keeperSocketPath(env, opts.home)
  const reply = (await ask(sock, { op: 'status' }, opts.timeoutMs ?? STATUS_TIMEOUT_MS)) as {
    ok?: boolean
    error?: unknown
    view?: { status?: { state?: string; port?: unknown; token?: unknown; message?: unknown }; rights?: unknown }
  } | null
  if (!reply || reply.ok !== true) {
    const why = typeof reply?.error === 'string' ? `: ${reply.error}` : ''
    throw new LiveError(`The keeper refused the status request${why}`)
  }
  const status = reply.view?.status
  const state = status?.state
  if (state === 'ready' && typeof status?.port === 'number' && typeof status.token === 'string' && status.token !== '') {
    const rights = reply.view?.rights === 'limited' || reply.view?.rights === 'full' ? reply.view.rights : null
    return { port: status.port, token: status.token, rights }
  }
  if (state === 'failed') {
    const message = typeof status?.message === 'string' ? ` (${status.message})` : ''
    throw new LiveError(`The keeper has no host: it gave up starting it${message}. Restart the Centralu app.`)
  }
  if (state === 'starting' || state === 'restarting') {
    throw new LiveError(`The keeper has no host yet (${state}). Wait a moment and run this again.`)
  }
  throw new LiveError('The keeper has no host yet, or answered in a shape this script does not know. Update the repository or restart the Centralu app.')
}

export function servePort(env: Env = process.env): number {
  const raw = env.PORT
  if (raw === undefined || raw.trim() === '') return DEFAULT_PORT
  const n = Number(raw)
  if (!/^\d+$/.test(raw.trim()) || n < 1 || n > 65535) throw new LiveError(`PORT must be a number from 1 to 65535, got "${raw}".`)
  return n
}

export function portIsFree(port: number): Promise<boolean> {
  return new Promise((done) => {
    const probe = net.createServer()
    probe.once('error', () => done(false))
    probe.listen(port, '127.0.0.1', () => probe.close(() => done(true)))
  })
}

function viteEntry(): string {
  const require = createRequire(join(WEB, 'package.json'))
  const pkgPath = require.resolve('vite/package.json')
  const bin = (JSON.parse(readFileSync(pkgPath, 'utf8')) as { bin: string | { vite: string } }).bin
  return join(dirname(pkgPath), typeof bin === 'string' ? bin : bin.vite)
}

export type Launch = { args: string[]; cwd: string; env: Env }

export type StartVite = (launch: Launch) => Promise<number>

function codeAfter(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code
  return 128 + (signal ? (osConstants.signals[signal] ?? 1) : 0)
}

const FORWARDED: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP']

export function launchVite({ args, cwd, env }: Launch, entry: string = viteEntry()): Promise<number> {
  return new Promise((done) => {
    const handlers = FORWARDED.map((sig) => {
      const forward = () => child.kill(sig)
      process.on(sig, forward)
      return [sig, forward] as const
    })
    const child: ChildProcess = spawn(process.execPath, [entry, ...args], { cwd, env: env as NodeJS.ProcessEnv, stdio: 'inherit' })
    const release = () => { for (const [sig, forward] of handlers) process.off(sig, forward) }
    child.on('exit', (code, signal) => { release(); done(codeAfter(code, signal)) })
    child.on('error', (e) => {
      release()
      console.error(`dev:live: Could not start Vite: ${e.message}`)
      done(1)
    })
  })
}

const startVite: StartVite = (launch) => launchVite(launch)

export type Deps = { startVite?: StartVite; log?: (line: string) => void; err?: (line: string) => void; platform?: string; home?: string }

export async function run(env: Env = process.env, deps: Deps = {}): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line))
  const err = deps.err ?? ((line: string) => console.error(line))
  try {
    const port = servePort(env)
    const door = await readHostDoor(env, { platform: deps.platform, home: deps.home })
    if (!(await portIsFree(port))) {
      throw new LiveError(`Port ${port} on 127.0.0.1 is already in use. The host accepts only 5173 and 5174: free it, or use PORT=${port === 5173 ? 5174 : 5173}.`)
    }
    log(`Open http://127.0.0.1:${port}/  (127.0.0.1, not localhost)`)
    log('Warning: the page carries a credential to this app\'s host (it reads every conversation), and any user of this machine can read it from there. Use this on a single-user machine only.')
    if (door.rights !== 'limited') log("This app's keeper predates the limited credential: the page carries the full host token, and can delete for good without asking. Update the app to close that.")
    log('The credential stays the same until the app is fully quit and opened again: run this again then.')
    return await (deps.startVite ?? startVite)({
      args: ['--config', 'vite.config.ts', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
      cwd: WEB,
      env: { ...env, VITE_HOST_URL: `ws://127.0.0.1:${door.port}`, VITE_HOST_TOKEN: door.token },
    })
  } catch (e) {
    if (e instanceof LiveError) {
      err(`dev:live: ${e.message}`)
      return 1
    }
    throw e
  }
}

if (isMain(import.meta.url)) {
  process.exitCode = await run()
}
