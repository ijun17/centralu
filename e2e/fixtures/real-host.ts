import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { createConnection, createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { PROTOCOL_VERSION, sessionLiveDefaults, type SessionInfo, type StoredMessage } from '@cc/protocol'
import { Store } from '../../packages/agent-host/src/dev-services/store.js'
import { environmentValues } from '../../packages/agent-host/src/os/process-env.js'
import { TEST_HOST_ENV } from '../../packages/agent-host/src/updates/updates.test-helpers.js'
import { removeTree } from '../../tooling/remove-tree.js'

const root = fileURLToPath(new URL('../../', import.meta.url))

export const RECOVERY_TOKEN = 'e2e-recovery-token'
const RECOVERY_UI_ORIGIN = 'http://127.0.0.1:5177'
export const RECOVERY_RELAY_PORT = 5178

export type Workspace = { dir: string; db: string; home: string; project: string; cleanup(): Promise<void> }

export function workspace(): Workspace {
  const dir = mkdtempSync(join(tmpdir(), 'centralu-e2e-recovery-'))
  const home = join(dir, 'home')
  const project = join(dir, 'project')
  mkdirSync(home)
  mkdirSync(project)
  mkdirSync(join(dir, 'data'))
  return { dir, db: join(dir, 'data', 'store.db'), home, project, cleanup: () => removeTree(dir) }
}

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
    permissionPreset: 'ask',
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

export type SpawnedHost = { child: ChildProcess; stderr: () => string; kill(signal?: NodeJS.Signals): Promise<void> }

const running = new Set<ChildProcess>()
let endsWithWorker = false

function resumeAndSignal(child: ChildProcess, signal: NodeJS.Signals): void {
  if (process.platform !== 'win32') child.kill('SIGCONT')
  child.kill(signal)
}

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
      } catch {}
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

export const homeEnv = (home: string): Record<string, string> => ({ HOME: home, USERPROFILE: home })

const HOST_MARK = 'CENTRALU_E2E_HOST_RUN'

function hostRun(): { env: Record<string, string>; gone(): Promise<void> } {
  const run = randomUUID()
  return { env: { [HOST_MARK]: run }, gone: () => gone(run) }
}

async function marked(run: string): Promise<number[]> {
  const values = await environmentValues(HOST_MARK, 'all').catch(() => new Map<number, string>())
  return [...values].filter(([, value]) => value === run).map(([pid]) => pid)
}

async function gone(run: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (let left = await marked(run); left.length > 0; left = await marked(run)) {
    if (Date.now() > deadline) throw new Error(`what the host started (${left.join(', ')}) was still running ${timeoutMs}ms after it exited`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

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

export class Relay {
  private server: Server
  private pairs = new Set<[Socket, Socket]>()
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
