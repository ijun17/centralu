import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createConnection, createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { PROTOCOL_VERSION, sessionLiveDefaults, type SessionInfo, type StoredMessage } from '@cc/protocol'
import { Store } from '../../packages/agent-host/src/dev-services/store.js'
import { environmentValues } from '../../packages/agent-host/src/os/process-env.js'
import { OFFLINE_UPDATES_ENV } from '../../packages/agent-host/src/updates.js'

/**
 * A real Agent Host process for the recovery e2e (#82): `main.ts` exactly as `pnpm host` runs it,
 * with everything it writes kept in a temporary folder — `--db`, `CC_DATA_DIR` and `HOME` all
 * point there, so neither the person's data folder nor their CLI logins are touched.
 *
 * The page does not talk to the host directly but through `Relay`, a TCP relay on the fixed
 * address the recovery vite server was built with (VITE_HOST_URL). That lets a test cut the
 * page's socket while the host stays up, keep the page out while the host is down, and restart the
 * host behind the same address, the way web and dev mode do.
 */

const root = fileURLToPath(new URL('../../', import.meta.url))

export const RECOVERY_TOKEN = 'e2e-recovery-token'
const RECOVERY_UI_ORIGIN = 'http://127.0.0.1:5177'
export const RECOVERY_RELAY_PORT = 5178

export type Workspace = { dir: string; db: string; home: string; project: string; cleanup(): void }

export function workspace(): Workspace {
  const dir = mkdtempSync(join(tmpdir(), 'centralu-e2e-recovery-'))
  const home = join(dir, 'home')
  const project = join(dir, 'project')
  mkdirSync(home)
  mkdirSync(project)
  mkdirSync(join(dir, 'data'))
  return { dir, db: join(dir, 'data', 'store.db'), home, project, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

/** Writes straight into the store while no host has it open */
export function withStore(db: string, fn: (store: Store) => void): void {
  const store = new Store(db)
  try {
    fn(store)
  } finally {
    store.close()
  }
}

export function seedSession(store: Store, projectId: string, id: string, name: string): void {
  store.sessions.upsertSession({
    id,
    projectId,
    kind: 'worker',
    tool: 'claude',
    externalId: null,
    name,
    autoNamed: false,
    state: 'idle',
    lastReadSeq: 0,
    lastSeq: 0,
    createdAt: Date.now(),
    waitingSince: null,
    live: false,
    model: null,
    effort: null,
    verbosity: null,
    serviceTier: null,
    permissionPreset: 'normal',
    importedFrom: null,
    worktree: null,
    parentSessionId: null,
    scopeSessionIds: null,
    roleAppend: null,
    appId: null,
    ...sessionLiveDefaults(),
  } satisfies SessionInfo)
}

export function storedUserLine(store: Store, sessionId: string, text: string): void {
  const message: StoredMessage = { sessionId, seq: store.messages.nextSeq(sessionId), role: 'user', kind: 'text', payload: { text }, ts: Date.now() }
  store.messages.appendMessages([message])
}

export type RealHost = { port: number } & SpawnedHost

export async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', () => r()))
  const { port } = probe.address() as { port: number }
  await new Promise<void>((r) => probe.close(() => r()))
  return port
}

export async function startHost(ws: Workspace, port: number): Promise<RealHost> {
  const argv = ['--import', 'tsx', 'packages/agent-host/src/main.ts', '--port', String(port), '--db', ws.db, '--token', RECOVERY_TOKEN]
  const env = { CC_DATA_DIR: join(ws.dir, 'data'), ...homeEnv(ws.home), CC_HOST_ALLOWED_ORIGINS: RECOVERY_UI_ORIGIN }
  return { port, ...(await spawnHost(argv, env, 'host')) }
}

/**
 * What every host a test starts runs with, whatever its stored settings: `CI` keeps it from installing by itself
 * (`installsByDefault`), `OFFLINE_UPDATES_ENV` from reaching the registry or npm at all (#2301)
 */
export const TEST_HOST_ENV: Record<string, string> = { CI: '1', [OFFLINE_UPDATES_ENV]: '1' }

export type SpawnedHost = { child: ChildProcess; stderr: () => string; kill(signal?: NodeJS.Signals): Promise<void> }

/**
 * The hosts this worker started that have not exited yet. A worker that ends on its own (a failed test, a timeout, a run
 * that is stopped) ends them in `process.on('exit')`: a host left running is orphaned, and one a test stopped with SIGSTOP is
 * left in state T, which ignores SIGTERM until it is resumed (#1890). A worker that is killed with SIGKILL (Playwright does
 * that after a stop that takes 5 minutes, or when the runner itself is killed) runs no code, and leaves its hosts running.
 */
const running = new Set<ChildProcess>()
let endsWithWorker = false

/** Resumes a process (a stopped one takes no signal, SIGKILL apart) and then sends it `signal`; Windows has no SIGCONT */
function resumeAndSignal(child: ChildProcess, signal: NodeJS.Signals): void {
  if (process.platform !== 'win32') child.kill('SIGCONT')
  child.kill(signal)
}

/**
 * Starts `node <argv>` as a host with the given environment and waits for its ready line. The one place a host of an e2e
 * is started and stopped: `kill` resumes the host first, so a test that stopped it (SIGSTOP, to model a link that went
 * quiet) and then failed does not leave `cleanup` waiting for an exit that never comes.
 */
export async function spawnHost(argv: string[], env: Record<string, string>, what: string): Promise<SpawnedHost> {
  const run = hostRun()
  const child = spawn(process.execPath, argv, { cwd: root, env: { ...process.env, ...env, ...TEST_HOST_ENV, ...run.env }, stdio: ['ignore', 'pipe', 'pipe'] })
  running.add(child)
  child.once('exit', () => running.delete(child))
  if (!endsWithWorker) {
    endsWithWorker = true
    process.on('exit', () => running.forEach((c) => resumeAndSignal(c, 'SIGKILL')))
  }
  let stderr = ''
  child.stderr.on('data', (d: Buffer) => (stderr += String(d)))
  await new Promise<void>((resolve, reject) => {
    const lines = createInterface({ input: child.stdout })
    const timer = setTimeout(() => reject(new Error(`${what} did not become ready\n${stderr}`)), 30_000)
    child.once('exit', (code) => reject(new Error(`${what} exited (${code}) before it was ready\n${stderr}`)))
    lines.on('line', (line) => {
      try {
        if ((JSON.parse(line) as { ready?: boolean }).ready) {
          clearTimeout(timer)
          resolve()
        }
      } catch {
        // Not the ready line
      }
    })
  })
  return {
    child,
    stderr: () => stderr,
    async kill(signal: NodeJS.Signals = 'SIGTERM') {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit')
        resumeAndSignal(child, signal)
        await exited
      }
      await run.gone()
    },
  }
}

/**
 * A host's home folder, for the variables a process reads it from: `HOME`, and on Windows `USERPROFILE`, which is where Node's
 * `os.homedir()` looks. With only `HOME` set, a host there read the person's own `~/.ssh/config`, and Settings → Machines
 * offered its hosts instead of the form a machine is typed into (#1839).
 */
export const homeEnv = (home: string): Record<string, string> => ({ HOME: home, USERPROFILE: home })

/*
 * What the host started is waited for too, not only the host (#368). Its probes (`claude --version`,
 * then `claude auth status`, which the window asks for through `agents.detect` on load) are not
 * ended with it, and with HOME in the workspace they write `home/.claude.json` and
 * `home/.claude/backups/` a moment after the host has exited. Removing the workspace then failed
 * with ENOTEMPTY when a write landed during the removal, and when it landed after, it made the
 * folder again: a Mac that had run the e2e suite for two days held 97 `centralu-e2e-recovery-*`
 * folders with exactly those files. The probes are left to finish rather than killed: the host
 * leaves them alone in the real app as well.
 *
 * They are found by a mark in their environment, which every process the host starts inherits,
 * not by walking the host's children. A list of children taken when the signal is sent misses
 * what the host starts after it: shutting down takes a moment, `agents.detect` runs its probes
 * one after the other, and an `auth status` started when `--version` returned in that moment was
 * on no list (a detect followed by a kill 150-450 ms later left those files behind in 2 of 27
 * runs). Once the host has exited its probes belong to init, so no later walk finds them either.
 * A mark has no such gap: after the host is gone only a marked process can start another one.
 * Unix only: `marked` finds no process on Windows, so there `gone()` returns at once and nothing waits for the probes.
 */
const HOST_MARK = 'CENTRALU_E2E_HOST_RUN'

/**
 * A mark for one host process: `env` goes into the host's environment, and `gone()` waits until no process
 * carrying it is left. Call `gone()` after the host has exited, and remove the host's folders only after it.
 */
function hostRun(): { env: Record<string, string>; gone(): Promise<void> } {
  const run = randomUUID()
  return { env: { [HOST_MARK]: run }, gone: () => gone(run) }
}

/**
 * The running processes whose environment carries `run` as the mark, at any depth below the host (the host's one
 * reader of another process's environment, `os/process-env.ts`). On macOS a platform binary's environment is not shown,
 * so what the host starts as `/bin/sh` is not waited for there; its node and agent children are.
 */
async function marked(run: string): Promise<number[]> {
  const values = await environmentValues(HOST_MARK, 'all').catch(() => new Map<number, string>())
  return [...values].filter(([, value]) => value === run).map(([pid]) => pid)
}

/** Waits until no process carries the mark `run`; the probes give up on their own after 5 s, so 15 s is generous */
async function gone(run: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (let left = await marked(run); left.length > 0; left = await marked(run)) {
    if (Date.now() > deadline) throw new Error(`what the host started (${left.join(', ')}) was still running ${timeoutMs}ms after it exited`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

/** One call over the host's own protocol, straight to the host (not through the relay), with `token` */
export async function hostCall(port: number, method: string, params: unknown, token = RECOVERY_TOKEN): Promise<{ result: unknown; currentSeq: number }> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`)
  try {
    return await new Promise((resolve, reject) => {
      let currentSeq = 0
      const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 10_000)
      socket.onerror = () => reject(new Error('socket error'))
      socket.onopen = () => socket.send(JSON.stringify({ kind: 'hello', token, protocolVersion: PROTOCOL_VERSION }))
      socket.onmessage = (m) => {
        const f = JSON.parse(String(m.data)) as { kind: string; id?: string; ok?: boolean; result?: unknown; currentSeq?: number; error?: { message: string } }
        if (f.kind === 'hello_ok') {
          currentSeq = f.currentSeq ?? 0
          socket.send(JSON.stringify({ kind: 'rpc', id: 'call', method, params }))
        }
        if (f.kind === 'res' && f.id === 'call') {
          clearTimeout(timer)
          if (f.ok) resolve({ result: f.result, currentSeq })
          else reject(new Error(f.error?.message ?? 'host error'))
        }
      }
    })
  } finally {
    socket.close()
  }
}

/** The TCP relay between the page and the host */
export class Relay {
  private server: Server
  private pairs = new Set<[Socket, Socket]>()
  /** While closed, a connection is refused the moment it arrives — the page cannot reach the host */
  closed = false

  constructor(private target: () => number) {
    this.server = createServer((page) => {
      if (this.closed) {
        page.destroy()
        return
      }
      const host = createConnection({ host: '127.0.0.1', port: this.target() })
      const pair: [Socket, Socket] = [page, host]
      this.pairs.add(pair)
      const end = () => {
        page.destroy()
        host.destroy()
        this.pairs.delete(pair)
      }
      page.on('error', end).on('close', end)
      host.on('error', end).on('close', end)
      page.pipe(host)
      host.pipe(page)
    })
  }

  listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(port, '127.0.0.1', () => {
        this.server.off('error', reject)
        resolve()
      })
    })
  }

  /** Cuts every open connection — a dropped socket, while the host itself stays up */
  drop(): void {
    for (const [page, host] of this.pairs) {
      page.destroy()
      host.destroy()
    }
    this.pairs.clear()
  }

  async close(): Promise<void> {
    this.drop()
    await new Promise<void>((r) => this.server.close(() => r()))
  }
}
