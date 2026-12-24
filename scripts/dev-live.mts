import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import net from 'node:net'
import { constants as osConstants } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from './is-main.mjs'
import { readFileSync } from 'node:fs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const WEB = join(ROOT, 'apps/web')

export const DEFAULT_PORT = 5173

export class LiveError extends Error {}

type Env = Record<string, string | undefined>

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

export type Deps = { startVite?: StartVite; log?: (line: string) => void; err?: (line: string) => void }

export async function run(env: Env = process.env, deps: Deps = {}): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line))
  const err = deps.err ?? ((line: string) => console.error(line))
  try {
    const port = servePort(env)
    if (!(await portIsFree(port))) {
      throw new LiveError(`Port ${port} on 127.0.0.1 is already in use. The host accepts only 5173 and 5174: free it, or use PORT=${port === 5173 ? 5174 : 5173}.`)
    }
    log('Open it from Centralu: search for "Open the dev tab". The tab can do everything the app can, so use this on a single-user machine only.')
    log('After Centralu restarts, open the tab again the same way. This server keeps running.')
    return await (deps.startVite ?? startVite)({
      args: ['--config', 'vite.config.ts', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
      cwd: WEB,
      env: { ...env, CC_DEV_LIVE: '1' },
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
