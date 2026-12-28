import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_CALL_TEXTS, RUN_STATUS_SPEC } from '../../tools/app-call-texts.js'
import type { NormalizedEvent, PermissionPreset } from '@cc/protocol'
import * as kit from '../../miniapps/runtime/test-helpers.js'
import { SessionMiniappsHub } from '../../miniapps/miniapps.test-helpers.js'
import type { MiniappSessionKey } from '../../miniapps/port.js'
import { attachWorld, type AttachWorld } from '../../miniapps/reach/session-miniapps.test-helpers.js'
import type { CreateSessionOpts, SessionHandle, SessionToolCalls } from '../contract.js'
import { servedTools } from '../../tools/runner.js'
import { NO_GIT } from './no-git.test-helpers.js'

type Req = { method: string; params: Record<string, unknown> }
type Fake = {
  requests: Req[]
  responses: { id: number | string; payload: unknown }[]
  trigger(r: { id: number | string; method: string; params?: unknown }): void
  note(n: { method: string; params?: unknown }): void
  request(method: string, params?: Record<string, unknown>): Promise<unknown>
  exit(): void
}

const state = vi.hoisted(() => ({
  instances: [] as Fake[],
}))

vi.mock('./client.js', () => ({
  CodexClient: class {
    requests: Req[] = []
    responses: { id: number | string; payload: unknown }[] = []
    constructor(private handlers: { onServerRequest: (r: unknown) => void; onNotification: (n: unknown) => void; onExit: (code: number | null, expected: boolean) => void }) {
      state.instances.push(this as unknown as Fake)
    }
    exit() {
      this.handlers.onExit(1, false)
    }
    stderrTail() {
      return ''
    }
    note(n: unknown) {
      this.handlers.onNotification(n)
    }
    request(method: string, params: Record<string, unknown> = {}) {
      this.requests.push({ method, params })
      if (method === 'thread/start') return Promise.resolve({ thread: { id: 'thread-1' } })
      if (method === 'thread/resume') return Promise.resolve({ thread: { id: params.threadId } })
      return Promise.resolve({})
    }
    notify() {}
    respond(id: number | string, payload: unknown) {
      this.responses.push({ id, payload })
    }
    trigger(r: unknown) {
      this.handlers.onServerRequest(r)
    }
    async dispose() {}
  },
}))

const { CodexAdapter } = await import('./index.js')

let w: AttachWorld
let hub: SessionMiniappsHub
let handle: SessionHandle | null = null
let events: NormalizedEvent[] = []

const BRIDGE = { url: 'ws://127.0.0.1:5999', token: 'tok-bridge' }
const WORKER: MiniappSessionKey = { id: 'codex-s1', kind: 'worker', projectId: 'p1' }
const ORCH: MiniappSessionKey = { id: 'codex-o1', kind: 'orchestrator', projectId: null }

async function start(key: MiniappSessionKey, over: Partial<CreateSessionOpts> = {}) {
  state.instances.length = 0
  events = []
  handle = await new CodexAdapter({ git: NO_GIT }).createSession(
    { sessionId: key.id, cwd: '/tmp', permissionPreset: 'ask', projectTrusted: key.projectId !== null, apps: hub.attach(key), centraluBridge: BRIDGE, ...over },
    (e) => events.push(e),
  )
  return state.instances[0]!
}
const threadConfig = (c: Fake, method: 'thread/start' | 'thread/resume') =>
  c.requests.find((r) => r.method === method)!.params.config as Record<string, unknown>
const mcpServers = (c: Fake, method: 'thread/start' | 'thread/resume' = 'thread/start') =>
  (threadConfig(c, method).mcp_servers ?? null) as Record<string, Record<string, unknown>> | null

beforeEach(() => {
  w = attachWorld(kit)
  w.plant('p1', 'notes')
  w.plant('p1', 'tasks')
  w.plant('p2', 'other')
  w.plant('itself', 'helper')
  w.rt.refresh()
  hub = new SessionMiniappsHub(w.rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC, toolListWaitMs: 10_000, callJoinWaitMs: 300 })
})

afterEach(async () => {
  await handle?.dispose()
  handle = null
  hub.dispose()
  await w.dispose()
})

const tools: SessionToolCalls = { role: 'session', served: () => servedTools('session'), run: async () => ({ text: '' }) }

describe("thread/start — Centralu's bridge alone, whatever apps the session has (#2231)", () => {
  it('a session with apps loads only the centralu bridge: the apps are reached through its app tool', async () => {
    const c = await start(WORKER, { centraluTools: tools })
    expect(Object.keys(mcpServers(c) ?? {})).toEqual(['centralu'])
    expect(mcpServers(c)!.centralu).toMatchObject({ default_tools_approval_mode: 'approve', tool_timeout_sec: 300 })
  })

  it('a session with neither tools nor a bridge loads no server, apps or not — most sessions start no extra process', async () => {
    const c = await start(WORKER)
    expect(mcpServers(c)).toBeNull()
  })

  it("the Assistant's resume loads the same single bridge, plus document blocking", async () => {
    const c = await start(ORCH, { centraluTools: tools, resumeExternalId: 'thread-old', noSettingFiles: true })
    expect(Object.keys(mcpServers(c, 'thread/resume') ?? {})).toEqual(['centralu'])
  })

  for (const preset of ['ask', 'auto'] as PermissionPreset[]) {
    it(`Centralu's own tools are approved up front under ${preset}: Codex never asks about an app call itself`, async () => {
      const c = await start(WORKER, { centraluTools: tools, permissionPreset: preset })
      expect(mcpServers(c)!.centralu!.default_tools_approval_mode).toBe('approve')
    })
  }
})

describe('elicitation — only our own server is accepted; no app stands behind one any more', () => {
  const elicit = (serverName: string, meta: Record<string, unknown> = { codex_approval_kind: 'mcp_tool_call' }) => ({
    id: 'e1',
    method: 'mcpServer/elicitation/request',
    params: { threadId: 'thread-1', turnId: 'turn-1', serverName, message: 'Allow?', _meta: meta },
  })

  it("declines a tool approval for an app- server: one of those is the repository's or the person's, never ours", async () => {
    const c = await start(WORKER, { centraluTools: tools })
    c.trigger(elicit('app-notes'))
    expect(c.responses).toEqual([{ id: 'e1', payload: { action: 'decline', content: null, _meta: null } }])
    expect(events.some((e) => e.type === 'approval_request')).toBe(false)
  })

  it("accepts centralu's own elicitation as before", async () => {
    const c = await start(WORKER, { centraluTools: tools })
    c.trigger(elicit('centralu'))
    expect(c.responses).toEqual([{ id: 'e1', payload: { action: 'accept', content: null, _meta: null } }])
  })
})

describe('stopping a session also stops its app calls — Codex', () => {
  it("interrupt cancels this session's app calls even with no turn running", async () => {
    const c = await start(WORKER)
    const p = hub.liveFor(WORKER.id)!.call('app-notes', 'hold', {})
    await kit.until(() => w.records('notes').some((r) => r.t === 'holding'), Boolean)
    handle!.interrupt()
    expect((await p).isError).toBe(true)
    await kit.until(() => w.records('notes').some((r) => r.t === 'aborted'), Boolean)
    expect(c.requests.some((r) => r.method === 'turn/interrupt')).toBe(false)
  })

  it("dispose also cancels this session's app calls", async () => {
    await start(WORKER)
    const p = hub.liveFor(WORKER.id)!.call('app-notes', 'hold', {})
    await kit.until(() => w.records('notes').some((r) => r.t === 'holding'), Boolean)
    await handle!.dispose()
    handle = null
    expect((await p).isError).toBe(true)
  })
})

describe('the in-conversation screen card id — Codex', () => {
  const mcpItem = (id: string, server: string, args: unknown, status = 'inProgress') => ({
    threadId: 'thread-1',
    item: { type: 'mcpToolCall', id, server, tool: 'app', arguments: args, status },
  })
  const poke = (to: number, app = 'notes') => ({ action: 'call', args: { app, tool: 'poke', input: { to } } })

  it("item/started's app call becomes the card for the call that came in through the bridge", async () => {
    const ids: Promise<string | null>[] = []
    hub.onCall((c) => ids.push(c.callId))
    const c = await start(WORKER)
    c.note({ method: 'item/started', params: mcpItem('call_7', 'centralu', poke(7)) })
    await hub.liveFor(WORKER.id)!.call('app-notes', 'poke', { to: 7 })
    expect(await ids[0]).toBe('call_7')
  })

  it('a call waiting for its approval keeps its card when a second message is refused in the middle of its turn', async () => {
    const ids: Promise<string | null>[] = []
    hub.onCall((c) => ids.push(c.callId))
    const c = await start(WORKER)
    c.note({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } })
    c.note({ method: 'item/started', params: mcpItem('call_waits', 'centralu', poke(10)) })
    c.request = () => Promise.reject(new Error('refused'))
    handle!.send('and one more thing')
    await kit.until(() => events.some((e) => e.type === 'error'), Boolean)
    await hub.liveFor(WORKER.id)!.call('app-notes', 'poke', { to: 10 })
    expect(await ids[0]).toBe('call_waits')
  })

  it('a call cut by the death of the process is let go', async () => {
    const attached = hub.attach(WORKER)
    const ended = vi.spyOn(attached, 'callEnded')
    const c = await start(WORKER, { apps: attached })
    c.note({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } })
    c.note({ method: 'item/started', params: mcpItem('call_dies', 'centralu', poke(11)) })
    expect(ended).not.toHaveBeenCalled()
    c.exit()
    expect(ended).toHaveBeenCalledWith()
  })

  it('a call whose turn ended without its result does not get matched by the same call of a later turn', async () => {
    const ids: Promise<string | null>[] = []
    hub.onCall((c) => ids.push(c.callId))
    const c = await start(WORKER)
    c.note({ method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } })
    c.note({ method: 'item/started', params: mcpItem('call_cut', 'centralu', poke(9)) })
    c.note({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'interrupted' } } })
    c.note({ method: 'item/started', params: mcpItem('call_again', 'centralu', poke(9)) })
    await hub.liveFor(WORKER.id)!.call('app-notes', 'poke', { to: 9 })
    expect(await ids[0]).toBe('call_again')
  })

  it('a card that has already ended does not get matched, and a call to another server, an app the session lacks, or another thread is not recorded', async () => {
    const ids: Promise<string | null>[] = []
    hub.dispose()
    hub = new SessionMiniappsHub(w.rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC, toolListWaitMs: 10_000, callJoinWaitMs: 150 })
    hub.onCall((c) => ids.push(c.callId))
    const c = await start(WORKER)
    c.note({ method: 'item/started', params: mcpItem('call_denied', 'centralu', poke(8)) })
    c.note({ method: 'item/completed', params: mcpItem('call_denied', 'centralu', poke(8), 'failed') })
    c.note({ method: 'item/started', params: { ...mcpItem('call_child', 'centralu', poke(8)), threadId: 'thread-child' } })
    c.note({ method: 'item/started', params: mcpItem('call_other', 'elsewhere', poke(8)) })
    c.note({ method: 'item/started', params: mcpItem('call_missing', 'centralu', poke(8, 'other')) })
    await hub.liveFor(WORKER.id)!.call('app-notes', 'poke', { to: 8 })
    expect(await ids[0]).toBeNull()
  })
})
