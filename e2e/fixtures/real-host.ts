import { mkdirSync, mkdtempSync } from 'node:fs'
import { createConnection, createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROTOCOL_VERSION, sessionLiveDefaults, type SessionInfo, type StoredMessage } from '@cc/protocol'
import { Store } from '../../packages/agent-host/src/dev-services/store.js'
import { startHostProcess, type HostProcess } from '../../tooling/host-process.test-helpers.js'
import { removeTree } from '../../tooling/remove-tree.js'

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

export type RealHost = HostProcess & { port: number }

export async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', () => r()))
  const { port } = probe.address() as { port: number }
  await new Promise<void>((r) => probe.close(() => r()))
  return port
}

export async function startHost(ws: Workspace, port: number): Promise<RealHost> {
  const args = ['--port', String(port), '--db', ws.db, '--token', RECOVERY_TOKEN]
  const env = { ...process.env, CC_DATA_DIR: join(ws.dir, 'data'), ...homeEnv(ws.home), CC_HOST_ALLOWED_ORIGINS: RECOVERY_UI_ORIGIN }
  return readyHost(startHostProcess({ args, env }))
}

export const readyHost = async (host: HostProcess): Promise<RealHost> => ({ ...host, port: await host.ready })

export const homeEnv = (home: string): Record<string, string> => ({ HOME: home, USERPROFILE: home })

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
