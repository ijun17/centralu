import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_CALL_TEXTS, RUN_STATUS_SPEC } from '../../tools/app-call-texts.js'
import * as kit from '../../miniapps/runtime/test-helpers.js'
import { SessionMiniappsHub } from '../../miniapps/miniapps.test-helpers.js'
import type { MiniappSessionKey } from '../../miniapps/port.js'
import { attachWorld, type AttachWorld } from '../../miniapps/reach/session-miniapps.test-helpers.js'
import type { SessionHandle } from '../contract.js'
import { servedTools } from '../../tools/runner.js'
import { CLAUDE_CLI } from './recorded.test-helpers.js'

const captured = vi.hoisted(() => ({
  options: null as Record<string, unknown> | null,
}))

vi.mock('@anthropic-ai/claude-agent-sdk', async (importActual) => ({
  ...(await importActual<typeof import('@anthropic-ai/claude-agent-sdk')>()),
  query: (args: { options: Record<string, unknown> }) => {
    captured.options = args.options
    return {
      [Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<unknown>>(() => {}) }),
      interrupt: async () => {},
      close: () => {},
      supportedCommands: async () => [],
      getContextUsage: async () => undefined,
    }
  },
}))

const { ClaudeAdapter } = await import('./index.js')

type Sent = { jsonrpc: '2.0'; id?: number; result?: Record<string, unknown>; error?: unknown }
type ListedTool = { name: string; description?: string; inputSchema?: unknown; _meta?: Record<string, unknown> }
type ServerConfig = { instance: { connect(t: unknown): Promise<void> } }

let w: AttachWorld
let hub: SessionMiniappsHub
let handle: SessionHandle | null = null
let lists: WeakMap<object, () => Promise<ListedTool[]>>

const READER: MiniappSessionKey = { id: 'claude-reader', kind: 'worker', projectId: 'p1' }

async function start(): Promise<void> {
  handle = await new ClaudeAdapter(CLAUDE_CLI).createSession(
    {
      sessionId: READER.id,
      cwd: '/tmp',
      permissionPreset: 'ask',
      projectTrusted: true,
      apps: hub.attach(READER),
      centraluTools: { role: 'session', served: () => servedTools('session'), run: async () => ({ text: '' }) },
    },
    () => {},
  )
}

async function listTools(config: ServerConfig): Promise<ListedTool[]> {
  const known = lists.get(config)
  if (known) return known()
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
  await config.instance.connect(pipe)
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
  const list = async () => ((await request('tools/list')) as { tools: ListedTool[] }).tools
  lists.set(config, list)
  return list()
}

async function residentPrefix(servers: Record<string, unknown>): Promise<string> {
  const resident: unknown[] = []
  for (const [name, config] of Object.entries(servers).sort(([a], [b]) => a.localeCompare(b))) {
    for (const t of await listTools(config as ServerConfig)) {
      if (t._meta?.['anthropic/alwaysLoad'] === true) resident.push({ name: `mcp__${name}__${t.name}`, description: t.description, input_schema: t.inputSchema })
    }
  }
  return JSON.stringify(resident)
}

async function everyTool(servers: Record<string, unknown>): Promise<string> {
  const all: unknown[] = []
  for (const [name, config] of Object.entries(servers).sort(([a], [b]) => a.localeCompare(b))) {
    for (const t of await listTools(config as ServerConfig)) all.push({ server: name, ...t })
  }
  return JSON.stringify(all)
}

const initial = () => (captured.options?.mcpServers ?? {}) as Record<string, unknown>
const attached = () => hub.liveFor(READER.id)?.current().map((a) => a.server) ?? []

beforeEach(() => {
  captured.options = null
  lists = new WeakMap()
  w = attachWorld(kit)
  w.plant('p1', 'notes')
  w.rt.refresh()
  hub = new SessionMiniappsHub(w.rt, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC, toolListWaitMs: 10_000, callJoinWaitMs: 300 })
})

afterEach(async () => {
  await handle?.dispose()
  handle = null
  hub.dispose()
  await w.dispose()
})

describe('the resident tool prefix of a Claude session', () => {
  it("holds an ordinary session's tools, every one loaded, and no app's", async () => {
    await start()
    const prefix = JSON.parse(await residentPrefix(initial())) as { name: string }[]
    expect(prefix.map((t) => t.name)).toEqual(['mcp__centralu__mail', 'mcp__centralu__sessions', 'mcp__centralu__miniapp'])
    expect((await listTools(initial()['centralu'] as ServerConfig)).map((t) => t.name)).toEqual(['mail', 'sessions', 'miniapp'])
  })

  it('has no app server, and every tool it offers stays byte-identical when an app is attached and detached', async () => {
    await start()
    const options = captured.options
    expect(attached()).toEqual(['app-notes'])
    expect(Object.keys(initial())).toEqual(['centralu'])
    const before = await everyTool(initial())

    w.plant('p1', 'later')
    w.rt.refresh()
    await kit.until(attached, (s) => s.includes('app-later'))
    expect(captured.options).toBe(options)
    expect(Object.keys(initial())).toEqual(['centralu'])
    expect(await everyTool(initial())).toBe(before)

    rmSync(join(w.roots.p1, '.centralu', 'miniapps', 'later', 'centralu.miniapp.json'))
    w.rt.refresh()
    await kit.until(attached, (s) => !s.includes('app-later'))
    expect(captured.options).toBe(options)
    expect(await everyTool(initial())).toBe(before)
  })
})
