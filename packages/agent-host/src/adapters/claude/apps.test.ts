import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_CALL_TEXTS, RUN_STATUS_SPEC } from '../../tools/app-call-texts.js'
import * as kit from '../../addons/runtime/test-helpers.js'
import { SessionAppsHub } from '../../addons/addons.test-helpers.js'
import type { AppSessionKey } from '../../addons/port.js'
import { attachWorld, type AttachWorld } from '../../addons/reach/session-addons.test-helpers.js'
import type { CreateSessionOpts, SessionHandle } from '../contract.js'
import { toolCallsOver } from '../frames/fakes.test-helpers.js'
import { CLAUDE_CLI } from './recorded.test-helpers.js'

type Sent = { jsonrpc: '2.0'; id?: number; method?: string; result?: Record<string, unknown>; error?: unknown }

const captured = vi.hoisted(() => ({
  options: null as Record<string, unknown> | null,
  feed: [] as unknown[],
  wake: null as (() => void) | null,
}))

vi.mock('@anthropic-ai/claude-agent-sdk', async (importActual) => ({
  ...(await importActual<typeof import('@anthropic-ai/claude-agent-sdk')>()),
  query: (args: { options: Record<string, unknown> }) => {
    captured.options = args.options
    return {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          const next = captured.feed.shift()
          if (next !== undefined) {
            yield next
            continue
          }
          await new Promise<void>((r) => (captured.wake = r))
        }
      },
      interrupt: async () => {},
      close: () => {},
      supportedCommands: async () => [],
      getContextUsage: async () => undefined,
    }
  },
}))

const { ClaudeAdapter } = await import('./index.js')

let w: AttachWorld
let hub: SessionAppsHub
let handle: SessionHandle | null = null

const WORKER: AppSessionKey = { id: 'claude-s1', kind: 'worker', projectId: 'p1' }
const servers = () => (captured.options?.mcpServers ?? {}) as Record<string, { type?: string; name?: string; instance?: unknown }>

let notices: string[] = []
let toolCalls: string[] = []

async function start(key: AppSessionKey, over: Partial<CreateSessionOpts> = {}) {
  notices = []
  toolCalls = []
  const centraluTools = toolCallsOver(
    { apps: { live: () => hub.liveFor(key.id), find: async () => ({ ok: true, apps: [] }), reach: async () => ({ ok: false, error: 'nothing to attach' }) } },
    { sessionId: key.id },
  )
  handle = await new ClaudeAdapter(CLAUDE_CLI).createSession(
    { sessionId: key.id, cwd: '/tmp', permissionPreset: 'ask', projectTrusted: key.projectId !== null, apps: hub.attach(key), centraluTools, ...over },
    (e) => {
      if (e.type === 'notice') notices.push(e.text)
      if (e.type === 'tool_call') toolCalls.push(e.callId)
    },
  )
  return handle
}

async function connect(server = 'centralu') {
  const sent: Sent[] = []
  const pipe = {
    onmessage: undefined as ((m: unknown) => void) | undefined,
    onclose: undefined as (() => void) | undefined,
    onerror: undefined as ((e: Error) => void) | undefined,
    async start() {},
    async send(m: Sent) {
      sent.push(m)
    },
    async close() {},
  }
  const cfg = servers()[server] as { instance: { connect(t: unknown): Promise<void> } }
  await cfg.instance.connect(pipe)
  let id = 0
  const request = async (method: string, params: Record<string, unknown> = {}) => {
    const my = ++id
    pipe.onmessage!({ jsonrpc: '2.0', id: my, method, params })
    const res = await kit.until(() => sent.find((m) => m.id === my), (m) => m !== undefined, 15_000)
    if (res!.error) throw new Error(JSON.stringify(res!.error))
    return res!.result!
  }
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-cli', version: '0' } })
  pipe.onmessage!({ jsonrpc: '2.0', method: 'notifications/initialized' })
  return { request, sent }
}

beforeEach(() => {
  captured.options = null
  captured.feed = []
  captured.wake = null
  w = attachWorld(kit)
  w.plant('p1', 'notes')
  w.plant('p1', 'tasks')
  w.plant('itself', 'helper')
  w.rt.refresh()
  hub = new SessionAppsHub(w.rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC, toolListWaitMs: 10_000, callJoinWaitMs: 300 })
})

afterEach(async () => {
  await handle?.dispose()
  handle = null
  hub.dispose()
  await w.dispose()
})

const appCall = (app: string, tool: string, args: Record<string, unknown> = {}, meta?: Record<string, unknown>) => ({
  name: 'addon',
  arguments: { action: 'call', args: { addon: app, tool, input: args } },
  ...(meta ? { _meta: meta } : {}),
})

describe("apps through Centralu's one server (#2231)", () => {
  it("loads Centralu's server alone, whatever apps the session has, and an ordinary worker still reads the user's own settings", async () => {
    await start(WORKER)
    expect(Object.keys(servers())).toEqual(['centralu'])
    const { request } = await connect()
    const { tools } = (await request('tools/list')) as { tools: { name: string }[] }
    expect(tools.map((t) => t.name)).toEqual(['mail', 'sessions', 'addon'])
    expect(captured.options).not.toHaveProperty('settingSources')
  })

  it('answers a CLI that started before the rename and still calls `app`, which the list no longer has', async () => {
    await start(WORKER)
    const { request } = await connect()
    const out = await request('tools/call', { name: 'app', arguments: { action: 'call', args: { app: 'notes', tool: 'poke', input: { to: 7 } } } })
    expect(out).toMatchObject({ content: [{ type: 'text', text: 'From the add-on "notes":' }, { type: 'text', text: 'poked 7' }], isError: false })
  })

  it("lists the session's apps, and one app's tools with the read-only mark and the schema the app declared", async () => {
    await start(WORKER)
    const { request } = await connect()
    const apps = (await request('tools/call', { name: 'addon', arguments: { action: 'find' } })) as { content: { text: string }[] }
    expect(apps.content[0]!.text).toMatch(/^- notes \(yours\): /m)
    expect(apps.content[0]!.text).toMatch(/^- tasks \(yours\): /m)
    const notes = (await request('tools/call', { name: 'addon', arguments: { action: 'find', args: { addon: 'notes' } } })) as { content: { text: string }[] }
    const text = notes.content[0]!.text
    expect(text).toContain('- peek: Reads the value without changing anything')
    expect(text).toContain('- poke {to}: Changes the value')
    expect(text).not.toContain('app_only')
  })

  it("an app call travels the runtime's one path as a session caller and is recorded; the app's result comes back as the app gave it, named as the app's", async () => {
    await start(WORKER)
    const { request } = await connect()
    const out = await request('tools/call', appCall('notes', 'poke', { to: 7 }))
    expect(out).toMatchObject({ content: [{ type: 'text', text: 'From the add-on "notes":' }, { type: 'text', text: 'poked 7' }], isError: false })
    const runs = w.rt.runs({ projectId: 'p1', appId: 'notes' })
    expect(runs.map((r) => [r.tool, r.callerKind, r.callerSessionId, r.status])).toEqual([['poke', 'session', 'claude-s1', 'ok']])
    const refused = (await request('tools/call', appCall('notes', 'app_only'))) as { isError?: boolean; content: { text: string }[] }
    expect(refused.isError).toBe(true)
    expect(refused.content.map((c) => c.text).join('\n')).toContain('notes has no tool "app_only"')
    expect(w.rt.runs({ projectId: 'p1', appId: 'notes' }).map((r) => `${r.tool} ${r.status}`)).toContain('app_only rejected')
    expect(await request('tools/call', appCall('app-notes', 'poke', { to: 8 }))).toMatchObject({ content: [{}, { type: 'text', text: 'poked 8' }] })
  })
})

describe('the conversation-view card id — Claude', () => {
  const heard = () => {
    const ids: Promise<string | null>[] = []
    hub.onCall((c) => ids.push(c.callId))
    return ids
  }

  it("the tool use id the CLI carries on the app call becomes that call's card id", async () => {
    const ids = heard()
    await start(WORKER)
    const { request } = await connect()
    await request('tools/call', appCall('notes', 'poke', { to: 1 }, { 'claudecode/toolUseId': 'toolu_01ABC', progressToken: 3 }))
    expect(ids).toHaveLength(1)
    expect(await ids[0]).toBe('toolu_01ABC')
  })

  it('matches against a tool_use from the stream when no id is carried along — a card that already has a result is not matched', async () => {
    const ids = heard()
    await start(WORKER)
    const { request } = await connect()
    const toolUse = (id: string, to: number) => ({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'mcp__centralu__app', input: { action: 'call', args: { app: 'notes', tool: 'poke', input: { to } } } }] },
    })
    captured.feed.push(toolUse('toolu_denied', 2), {
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_denied', is_error: true, content: 'denied' }] },
    })
    captured.feed.push(toolUse('toolu_ok', 2))
    captured.wake?.()
    await kit.until(() => toolCalls, (ids) => ids.includes('toolu_ok'))
    await request('tools/call', appCall('notes', 'poke', { to: 2 }))
    expect(await ids[0]).toBe('toolu_ok')
  })
})

function sendRaw(id: number, params: Record<string, unknown>) {
  const pipe = (servers()['centralu'] as unknown as { instance: { server: { transport: { onmessage(m: unknown): void } } } }).instance.server.transport
  pipe.onmessage({ jsonrpc: '2.0', id, method: 'tools/call', params })
}

describe('a slow call — Claude waits', () => {
  it('still does not return early with "still running" even after 240 seconds — the result arrives when it finishes', async () => {
    await start(WORKER)
    const { request, sent } = await connect()
    await request('tools/list')
    const realSetTimeout = globalThis.setTimeout
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      sendRaw(900, appCall('notes', 'hold'))
      const deadline = performance.now() + 15_000
      while (!w.records('notes').some((r) => r.t === 'holding')) {
        if (performance.now() > deadline) throw new Error('the add-on never started holding')
        await new Promise((r) => realSetTimeout(r, 10))
      }
      await vi.advanceTimersByTimeAsync(6 * 60_000)
      expect(sent.find((m) => m.id === 900)).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
    const { writeFileSync } = await import('node:fs')
    writeFileSync(w.gate('notes'), '')
    const answer = await kit.until(() => sent.find((m) => m.id === 900), (m) => m !== undefined, 10_000)
    expect(answer!.result).toMatchObject({ content: [{ type: 'text', text: 'From the add-on "notes":' }, { type: 'text', text: 'released' }], isError: false })
  })
})

describe('stopping stops app calls too — Claude', () => {
  async function holdViaCli() {
    const { request, sent } = await connect()
    await request('tools/list')
    sendRaw(700, appCall('notes', 'hold'))
    await kit.until(() => w.records('notes').some((r) => r.t === 'holding'), Boolean)
    return sent
  }

  it('interrupt cancels an app call in progress — the app receives the cancellation, and the CLI sees a failure', async () => {
    const h = await start(WORKER)
    const sent = await holdViaCli()
    h.interrupt()
    const answer = await kit.until(() => sent.find((m) => m.id === 700), (m) => m !== undefined)
    expect(answer!.result).toMatchObject({ isError: true })
    await kit.until(() => w.records('notes').some((r) => r.t === 'aborted'), Boolean)
    expect(w.rt.runs({ projectId: 'p1', appId: 'notes' })[0]).toMatchObject({ tool: 'hold', status: 'cancelled' })
  })

  it('dispose also cancels an app call in progress', async () => {
    const h = await start(WORKER)
    await holdViaCli()
    await h.dispose()
    handle = null
    await kit.until(() => w.records('notes').some((r) => r.t === 'aborted'), Boolean)
  })
})
