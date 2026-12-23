import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { PROTOCOL_VERSION, type AdapterCapabilities, type SessionInfo, type ToolName } from '@cc/protocol'
import { storeRunLedger, Miniapps } from '../../miniapps/miniapps.test-helpers.js'
import { PROJECT_MINIAPPS, plantMiniapp, until } from '../../miniapps/runtime/test-helpers.js'
import { Store } from '../../dev-services/store.js'
import { METHOD_RIGHTS, createRpcHandler } from '../../rpc.js'
import { testHost, type TestHost } from '../../test-host.js'
import { FIXTURE_MINIAPP } from '../../miniapps/reach/session-miniapps.test-helpers.js'
import { trustedProject } from '../../sessions/trusted-project.test-helpers.js'
import { HostServer } from '../../transport/server.js'
import type { AgentAdapter, CreateSessionOpts, SessionHandle } from '../contract.js'
import { bridgeAddress } from '../../transport/keeper-control.js'
import { bridgeToken } from '../../transport/bridge-token.js'
import { bridgePath } from '../bridge-path.js'

class Handle implements SessionHandle {
  externalId = 'ext'
  constructor(readonly sessionId: string) {}
  bypassesApprovals() {
    return true
  }
  send() {}
  respondApproval() {
    return false
  }
  interrupt() {}
  async dispose() {}
}

class NullAdapter implements AgentAdapter {
  constructor(readonly tool: ToolName = 'codex') {}
  descriptor = { name: 'codex', label: 'Codex', mark: 'X', install: 'x', login: 'x' }
  readonly capabilities: AdapterCapabilities = {
    approvals: true, contextUsage: 'exact', resume: true, autoTitle: true, attachments: [], verbosities: [], exclusiveWriter: true, backgroundTasks: false,
  }
  async detect() {
    return { tool: this.tool, installed: true, loggedIn: true, detail: 'fake' }
  }
  async createSession(opts: CreateSessionOpts) {
    if (opts.centraluBridge) handedBridge.set(opts.sessionId, opts.centraluBridge)
    return new Handle(opts.sessionId)
  }
}

const TOKEN = 'bridge-test-token-0123'
const handedBridge = new Map<string, { url: string; token: string }>()
let root = ''
let store: Store
let rt: Miniapps
let mgr: TestHost
let server: HostServer
let port = 0
let call: (method: string, params: unknown) => Promise<unknown>
let projectId = ''
let helperProject = ''
let bridges: ChildProcessWithoutNullStreams[] = []
let gate = ''

function bridge(sessionId: string, env: Record<string, string> = {}) {
  const credential = handedBridge.get(sessionId)?.token ?? bridgeToken(TOKEN, sessionId)
  const child = spawn(process.execPath, [bridgePath()], {
    env: { ...process.env, CC_HOST_URL: `ws://127.0.0.1:${port}`, CC_BRIDGE_TOKEN: credential, CC_SESSION_ID: sessionId, ...env },
  })
  bridges.push(child)
  const got: { id?: number; result?: Record<string, unknown>; error?: { message: string } }[] = []
  let buf = ''
  child.stdout.on('data', (chunk) => {
    buf += String(chunk)
    for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      if (line.trim()) got.push(JSON.parse(line))
    }
  })
  let id = 0
  const request = async (method: string, params: Record<string, unknown> = {}) => {
    const my = ++id
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: my, method, params })}\n`)
    return (await until(() => got.find((m) => m.id === my), (m) => m !== undefined, 15_000))!
  }
  return { request }
}

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-apps-bridge-')))
  const proj = join(root, 'proj')
  const dataRoot = join(root, 'data')
  vi.stubEnv('CC_DATA_DIR', dataRoot)
  mkdirSync(proj)
  mkdirSync(dataRoot)
  gate = join(root, 'notes.gate')
  plantMiniapp(join(proj, ...PROJECT_MINIAPPS), 'notes', { server: { command: process.execPath, args: [FIXTURE_MINIAPP, '--mode', 'attach', '--gate', gate] } })
  plantMiniapp(join(root, 'own'), 'helper', { server: { command: process.execPath, args: [FIXTURE_MINIAPP, '--mode', 'attach'] } })

  store = new Store()
  const adapters = new Map<ToolName, AgentAdapter>([['codex', new NullAdapter()], ['opencode', new NullAdapter('opencode')]])
  mgr = testHost(store, adapters, () => {}, (sessionId) => bridgeAddress(undefined, port, TOKEN, sessionId))
  rt = new Miniapps({ projects: () => store.projects.projectRoots(), dataRoot, reservedIds: ['control'], runs: storeRunLedger(store) })
  mgr.apps.attachRuntime(rt)
  store.projectRoots.onChanged(() => rt.refresh())
  const rpc = createRpcHandler(mgr, adapters, { externalApps: rt })
  call = (m, p) => rpc(m as never, p)
  server = new HostServer({ rights: METHOD_RIGHTS, port: 0, token: TOKEN, onRpc: (m, p) => rpc(m as never, p) })
  port = await server.listen()
  projectId = ((await rpc('projects.add', { path: proj })) as { id: string }).id
  await rpc('projects.setTrusted', { projectId, trusted: true })
  helperProject = (await trustedProject(call, join(root, 'own', 'helper'))).id
})

afterEach(async () => {
  for (const b of bridges) b.kill()
  bridges = []
  handedBridge.clear()
  await mgr.tenure.disposeAll()
  await rt.dispose()
  await server.close()
  rmSync(root, { recursive: true, force: true })
})

const worker = async (permissionPreset: 'ask' | 'auto' = 'ask', tool: ToolName = 'codex') =>
  (await mgr.starts.createSession({ projectId, cwd: root, tool, permissionPreset })) as SessionInfo

const appCall = (app: string, tool: string, input: Record<string, unknown> = {}) => ({ name: 'miniapp', arguments: { action: 'call', args: { miniapp: app, tool, input } } })
const fromApp = (app: string, text: string) => [{ type: 'text', text: `From the mini app "${app}":` }, { type: 'text', text }]

describe("the bridge — apps through Centralu's app tool, end to end, seen from Codex's own spot (#2231)", () => {
  it("the bridge's tool list has the app tool, and listing one app gives its agent tools with the read-only mark", async () => {
    const s = await worker()
    const { request } = bridge(s.id)
    const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex', version: '0' } })
    expect(init.result).toMatchObject({ serverInfo: { name: 'centralu' }, capabilities: { tools: {} } })
    const list = await request('tools/list')
    expect((list.result as { tools: { name: string }[] }).tools.map((t) => t.name)).toContain('miniapp')
    const notes = await request('tools/call', { name: 'miniapp', arguments: { action: 'find', args: { miniapp: 'notes' } } })
    const text = JSON.stringify(notes.result)
    expect(text).toContain('- peek: Reads the value without changing anything')
    expect(text).not.toContain('app_only')
  })

  it("an app call reaches the runtime with that session as the caller, is logged, and comes back as the app's own result", async () => {
    const s = await worker('auto')
    const { request } = bridge(s.id)
    await request('initialize', {})
    const out = await request('tools/call', appCall('notes', 'poke', { to: 5 }))
    expect(out.result).toMatchObject({ content: fromApp('notes', 'poked 5'), isError: false })
    expect(rt.runs({ projectId, appId: 'notes' }).map((r) => [r.tool, r.callerKind, r.callerSessionId])).toEqual([['poke', 'session', s.id]])
  })

  it("an app the session cannot use cannot be called — the host decides this, not the bridge; a root app it has not reached yet is reached by the call", async () => {
    const s = await worker('auto')
    const { request } = bridge(s.id)
    await request('initialize', {})
    const out = await request('tools/call', appCall('nosuch', 'peek'))
    expect(out.result).toMatchObject({ isError: true })
    expect(JSON.stringify(out.result)).toMatch(/no Centralu mini app is named \\"nosuch\\"/i)
    expect(rt.runs({ projectId: helperProject, appId: 'helper' })).toEqual([])
    expect((await request('tools/call', appCall('helper', 'peek'))).result).toMatchObject({ isError: false })
    expect(rt.runs({ projectId: helperProject, appId: 'helper' }).map((r) => [r.tool, r.callerSessionId])).toEqual([['peek', s.id]])
  })

  it('cannot call under the name of a session the host does not have', async () => {
    const { request } = bridge('00000000-0000-4000-8000-000000000000')
    await request('initialize', {})
    const out = await request('tools/call', appCall('notes', 'peek'))
    expect(out.result).toMatchObject({ isError: true })
    expect(rt.runs({ projectId, appId: 'notes' })).toEqual([])
  })

  it("under ask, a write asks the person with the host's card in the session, whatever the CLI's own mode; their Allow runs it, and a read never asks", async () => {
    const s = await worker()
    const { request } = bridge(s.id)
    await request('initialize', {})
    expect((await request('tools/call', appCall('notes', 'peek'))).result).toMatchObject({ isError: false })
    const pending = request('tools/call', appCall('notes', 'poke', { to: 4 }))
    const card = await until(() => mgr.table.listSessions().find((x) => x.id === s.id)?.pendingApproval, (c) => c !== undefined && c !== null, 10_000)
    expect(card!.detail).toMatchObject({ kind: 'other', raw: expect.stringContaining('notes: poke {"to":4}'), about: 'app_call' })
    expect(rt.runs({ projectId, appId: 'notes' }).map((r) => r.tool)).toEqual(['peek'])
    await call('agents.respondApproval', { sessionId: s.id, requestId: card!.requestId, decision: 'allow' })
    expect((await pending).result).toMatchObject({ content: fromApp('notes', 'poked 4'), isError: false })
  })
})

describe('the bridge — an ACP agent reaches apps through the same host gate and card (#2231)', () => {
  it('under ask, its write raises the host card and runs only on Allow; a Deny runs nothing', async () => {
    const s = await worker('ask', 'opencode')
    const { request } = bridge(s.id)
    await request('initialize', {})
    const denied = request('tools/call', appCall('notes', 'poke', { to: 6 }))
    const card = await until(() => mgr.table.listSessions().find((x) => x.id === s.id)?.pendingApproval, (c) => c !== undefined && c !== null, 10_000)
    await call('agents.respondApproval', { sessionId: s.id, requestId: card!.requestId, decision: 'deny' })
    expect((await denied).result).toMatchObject({ isError: true })
    expect(JSON.stringify((await denied).result)).toContain('The person denied this call. Nothing ran.')
    expect(rt.runs({ projectId, appId: 'notes' })).toEqual([])
  })
})

async function rawClient(token: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  const frames: { kind: string; id?: string; ok?: boolean; error?: { message: string } }[] = []
  ws.on('message', (d) => frames.push(JSON.parse(String(d))))
  await new Promise<void>((r) => ws.once('open', () => r()))
  ws.send(JSON.stringify({ kind: 'hello', token, protocolVersion: PROTOCOL_VERSION }))
  let n = 0
  return {
    rpc: async (method: string, params: unknown) => {
      const id = `c${++n}`
      ws.send(JSON.stringify({ kind: 'rpc', id, method, params }))
      return (await until(() => frames.find((f) => f.kind === 'res' && f.id === id), (f) => f !== undefined, 5_000))!
    },
    close: () => ws.close(),
  }
}

describe("the bridge — its credential opens only its own session's bridge calls (#382)", () => {
  it("the adapter is handed a credential that is not the host's token, and a bridge holding it reaches the app", async () => {
    const s = await worker('auto')
    const handed = handedBridge.get(s.id)!
    expect(handed.token).not.toContain(TOKEN)
    const { request } = bridge(s.id)
    await request('initialize', {})
    const out = await request('tools/call', appCall('notes', 'poke', { to: 3 }))
    expect(out.result).toMatchObject({ content: fromApp('notes', 'poked 3'), isError: false })
  })

  it("a bridge holding one session's credential cannot call as another session", async () => {
    const a = await worker('auto')
    const b = await worker('auto')
    const { request } = bridge(b.id, { CC_BRIDGE_TOKEN: handedBridge.get(a.id)!.token })
    await request('initialize', {})
    const out = await request('tools/call', appCall('notes', 'poke', { to: 1 }))
    expect(out.result).toMatchObject({ isError: true })
    expect(JSON.stringify(out.result)).toContain('for another session')
    expect(rt.runs({ projectId, appId: 'notes' })).toEqual([])
  })

  it("cannot set its session's preset to auto or change a project's trust, nor call the removed app bridge methods", async () => {
    const s = await worker()
    const stolen = await rawClient(handedBridge.get(s.id)!.token)
    const preset = await stolen.rpc('agents.updateSettings', { sessionId: s.id, permissionPreset: 'auto' })
    const trust = await stolen.rpc('projects.setTrusted', { projectId, trusted: false })
    const old = await stolen.rpc('apps.sessionCall', { sessionId: s.id, server: 'app-notes', name: 'poke', args: { to: 1 } })
    stolen.close()
    expect(preset).toMatchObject({ ok: false, error: { message: expect.stringContaining('cannot call agents.updateSettings') } })
    expect(trust).toMatchObject({ ok: false, error: { message: expect.stringContaining('cannot call projects.setTrusted') } })
    expect(old).toMatchObject({ ok: false })
    const sessions = (await call('sessions.list', {})) as SessionInfo[]
    expect(sessions.find((x) => x.id === s.id)?.permissionPreset).toBe('ask')
    const projects = (await call('projects.list', {})) as { id: string; trusted: boolean }[]
    expect(projects.find((p) => p.id === projectId)?.trusted).toBe(true)
    expect(rt.runs({ projectId, appId: 'notes' })).toEqual([])
  })
})
