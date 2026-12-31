import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SLEEP_AFTER_MINUTES, type AdapterCapabilities, type NormalizedEvent, type SessionInfo, type ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, EventSink, SessionHandle } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import type { SessionIdle } from '../idle.js'
import { createRpcHandler } from '../rpc.js'
import { ClaudeStreamNormalizer } from '../adapters/claude/normalize.js'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'
import { testHost, type TestHost } from '../test-host.js'
import {
  SessionSleeper,
  sleepDecision,
  sleepOverrideFrom,
  type SleepProcesses,
  type SleepSessions,
} from './sleep.js'
import { sdk } from '../adapters/claude/sdk-message.test-helpers.js'
import { PROBLEM, REPLAYED, replayAdapters } from '../adapters/frames/replay-agent.test-helpers.js'
import { temporaryFolder } from '../adapters/frames/replay.test-helpers.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import { MINUTE_MS } from '../kernel/time-constants.js'

const IDLE: SessionIdle = { idle: true }

describe('the rule, as data', () => {
  const base = { live: true, supported: true, idle: IDLE, waitsOn: 0, quietFor: 15 * MINUTE_MS, afterMs: 15 * MINUTE_MS }

  it('sleeps a live, idle session of a tool that may sleep, once it has been quiet for the set time', () => {
    expect(sleepDecision(base)).toEqual({ sleep: true })
    expect(sleepDecision({ ...base, quietFor: 15 * MINUTE_MS - 1 })).toEqual({ sleep: false, why: 'recent' })
  })

  it('keeps awake what a person would lose, and what is about to be answered', () => {
    for (const reason of ['turn', 'approval', 'question', 'background', 'background_unknown'] as const) {
      expect(sleepDecision({ ...base, idle: { idle: false, reason } })).toEqual({ sleep: false, why: reason })
    }
    expect(sleepDecision({ ...base, waitsOn: 1 })).toEqual({ sleep: false, why: 'waits_on' })
  })

  it('never with the setting off, a tool that may not sleep, or a session already asleep', () => {
    expect(sleepDecision({ ...base, afterMs: null })).toEqual({ sleep: false, why: 'off' })
    expect(sleepDecision({ ...base, supported: false })).toEqual({ sleep: false, why: 'unsupported' })
    expect(sleepDecision({ ...base, live: false })).toEqual({ sleep: false, why: 'not_live' })
  })
})

function fakeSessions() {
  const rows = new Map<string, { s: SessionInfo; idle: SessionIdle; waitsOn: string[] }>()
  const slept: string[] = []
  const sessions: SleepSessions & SleepProcesses = {
    listSessions: () => [...rows.values()].map((r) => r.s),
    sessionIdle: (id) => rows.get(id)!.idle,
    waitsOn: (id) => rows.get(id)!.waitsOn,
    sleepSession: async (id) => {
      slept.push(id)
      rows.get(id)!.s = { ...rows.get(id)!.s, live: false }
      return true
    },
  }
  const add = (id: string, tool: ToolName = 'claude') =>
    rows.set(id, { s: { id, tool, live: true } as SessionInfo, idle: IDLE, waitsOn: [] })
  return { rows, sessions, slept, add }
}

describe('the sleeper', () => {
  let now = 0
  const clock = () => now

  it('puts a session to sleep once it has been quiet for the set time, counted from host start or its last event', async () => {
    now = 1_000
    const f = fakeSessions()
    f.add('a')
    f.add('b')
    const sleeper = new SessionSleeper({ sessions: f.sessions, processes: f.sessions, canSleep: () => true, now: clock })
    now += 10 * MINUTE_MS
    sleeper.observe({ type: 'message_delta', sessionId: 'b', role: 'assistant', text: 'still here' })
    now += 5 * MINUTE_MS - 1
    expect(await sleeper.sweep()).toEqual([])
    now += 1
    expect(await sleeper.sweep()).toEqual(['a'])
    now += 10 * MINUTE_MS
    expect(await sleeper.sweep()).toEqual(['b'])
    expect(await sleeper.sweep()).toEqual([])
    expect(f.slept).toEqual(['a', 'b'])
  })

  it('sweeps once a minute whatever the setting, so a value changed while it runs is followed with no restart, at most a minute late', async () => {
    vi.useFakeTimers({ now: 0 })
    try {
      const f = fakeSessions()
      f.add('a')
      let after: number | null = null
      const sleeper = new SessionSleeper({ sessions: f.sessions, processes: f.sessions, canSleep: () => true, readAfterMinutes: () => after })
      sleeper.start()
      await vi.advanceTimersByTimeAsync(10 * MINUTE_MS + 30_000)
      expect(f.slept).toEqual([])
      after = 5
      await vi.advanceTimersByTimeAsync(MINUTE_MS)
      expect(f.slept).toEqual(['a'])
      sleeper.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves busy sessions, sessions waiting on a child, and tools that may not sleep', async () => {
    now = 0
    const f = fakeSessions()
    f.add('turn')
    f.add('parent')
    f.add('codex', 'codex')
    f.rows.get('turn')!.idle = { idle: false, reason: 'turn' }
    f.rows.get('parent')!.waitsOn = ['child']
    const sleeper = new SessionSleeper({ sessions: f.sessions, processes: f.sessions, canSleep: (tool) => tool === 'claude', now: clock })
    now += 60 * MINUTE_MS
    expect(await sleeper.sweep()).toEqual([])
    expect(sleeper.decide(f.rows.get('codex')!.s)).toEqual({ sleep: false, why: 'unsupported' })
    f.rows.get('parent')!.waitsOn = []
    expect(await sleeper.sweep()).toEqual(['parent'])
  })

  it('follows the setting as it changes: off sleeps nothing, and an override replaces it, unless it is unreadable', async () => {
    expect(sleepOverrideFrom('2000')).toBe(2000)
    for (const bad of [undefined, '', '0', 'x']) expect(sleepOverrideFrom(bad)).toBeNull()
    now = 0
    const f = fakeSessions()
    f.add('a')
    let after: number | null = 30
    const sleeper = new SessionSleeper({ sessions: f.sessions, processes: f.sessions, canSleep: () => true, now: clock, readAfterMinutes: () => after })
    expect(sleeper.policy()).toEqual({ afterMinutes: 30 })
    now += 20 * MINUTE_MS
    expect(await sleeper.sweep()).toEqual([])
    after = null
    expect(sleeper.policy()).toEqual({ afterMinutes: null })
    now += 600 * MINUTE_MS
    expect(await sleeper.sweep()).toEqual([])
    after = 5
    expect(await sleeper.sweep()).toEqual(['a'])
    sleeper.stop()
    const none = fakeSessions().sessions
    const fast = new SessionSleeper({ sessions: none, processes: none, canSleep: () => true, readAfterMinutes: () => 15, overrideMs: 2000 })
    expect(fast.afterMs()).toBe(2000)
  })
})

class Handle implements SessionHandle {
  sent: string[] = []
  disposed = false
  disposals = 0
  private closing = false
  queuedInputs?: () => number
  constructor(
    readonly sessionId: string,
    readonly opts: CreateSessionOpts,
    readonly emit: EventSink,
    public externalId: string | null,
    private readonly gate: () => Promise<void>,
  ) {}
  send(text: string) {
    this.sent.push(text)
    this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
  }
  interrupt() {}
  async dispose() {
    this.disposals++
    if (this.closing) return
    this.closing = true
    await this.gate()
    this.disposed = true
  }
}

class Adapter implements AgentAdapter {
  readonly tool: ToolName = 'claude'
  descriptor = { name: 'claude', label: 'Claude Code', mark: 'C', install: 'x', login: 'x' }
  readonly capabilities: AdapterCapabilities = {
    approvals: true, contextUsage: 'exact', resume: true, autoTitle: true, attachments: [], verbosities: [], exclusiveWriter: false, backgroundTasks: true, sleep: true,
  }
  created: Handle[] = []
  private disposeGate: Promise<void> | null = null
  private openDispose: (() => void) | null = null
  holdDispose() {
    this.disposeGate = new Promise((r) => (this.openDispose = r))
  }
  releaseDispose() {
    this.disposeGate = null
    this.openDispose?.()
  }
  async detect() {
    return { tool: this.tool, installed: true, loggedIn: true, detail: 'fake' }
  }
  async createSession(opts: CreateSessionOpts, emit: EventSink) {
    const h = new Handle(opts.sessionId, opts, emit, opts.resumeExternalId ?? `ext-${opts.sessionId}`, async () => {
      if (this.disposeGate) await this.disposeGate
    })
    this.created.push(h)
    return h
  }
  get last() {
    return this.created.at(-1)!
  }
}

describe('a session put to sleep, on the sessions module', () => {
  let store: Store
  let adapter: Adapter
  let mgr: TestHost
  let events: NormalizedEvent[]
  let rpc: ReturnType<typeof createRpcHandler>

  const build = (s: Store) => {
    const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
    const m = testHost(s, adapters, (e) => events.push(e))
    return { m, rpc: createRpcHandler(m, adapters) }
  }

  beforeEach(() => {
    store = new Store()
    adapter = new Adapter()
    events = []
    ;({ m: mgr, rpc } = build(store))
  })
  afterEach(async () => {
    await mgr.tenure.disposeAll()
    store.close()
  })

  async function idleSession(): Promise<string> {
    const p = (await trustedProject(rpc, tmpdir())) as { id: string }
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    await mgr.inputs.send(s.id, 'hello')
    adapter.last.emit({ type: 'message_delta', sessionId: s.id, role: 'assistant', text: 'hi' })
    adapter.last.emit({ type: 'turn_complete', sessionId: s.id })
    return s.id
  }
  const live = (id: string) => mgr.table.listSessions().find((s) => s.id === id)!.live

  it('ends the process, lists the session as asleep and says so; the next message resumes the same conversation', async () => {
    const id = await idleSession()
    const first = adapter.last
    expect(await mgr.processes.sleepSession(id)).toBe(true)
    expect(first.disposed).toBe(true)
    expect(live(id)).toBe(false)
    expect(events).toContainEqual({ type: 'session_live', sessionId: id, live: false, reason: 'asleep' })

    await mgr.inputs.send(id, 'are you there?')
    expect(adapter.created).toHaveLength(2)
    expect(adapter.last.opts.resumeExternalId).toBe(`ext-${id}`)
    expect(adapter.last.sent).toEqual(['are you there?'])
    expect(first.sent).toEqual(['hello'])
    expect(live(id)).toBe(true)
    expect(events).toContainEqual({ type: 'session_live', sessionId: id, live: true })
  })

  it('refuses while anything a person would lose is held: a turn, an approval, background work', async () => {
    const id = await idleSession()
    const h = adapter.last
    h.emit({ type: 'state_change', sessionId: id, state: 'working' })
    expect(await mgr.processes.sleepSession(id)).toBe(false)
    h.emit({ type: 'approval_request', sessionId: id, requestId: 'r1', detail: { kind: 'command', command: 'ls', cwd: '/' } })
    expect(await mgr.processes.sleepSession(id)).toBe(false)
    h.emit({ type: 'approval_resolved', sessionId: id, requestId: 'r1', decision: 'allow' })
    h.emit({ type: 'turn_complete', sessionId: id })
    h.emit({ type: 'background_tasks', sessionId: id, live: [{ id: 't1', kind: 'shell', description: 'npm run dev', status: 'running' }] })
    expect(await mgr.processes.sleepSession(id)).toBe(false)
    expect(h.disposed).toBe(false)
    h.emit({ type: 'background_tasks', sessionId: id, live: [], ended: [{ id: 't1', kind: 'shell', description: 'npm run dev', status: 'completed' }] })
    expect(await mgr.processes.sleepSession(id)).toBe(true)
  })

  it('stays awake while a message waits in the tool, which would go with the process (#3141)', async () => {
    const id = await idleSession()
    adapter.last.queuedInputs = () => 1
    expect(await mgr.processes.sleepSession(id)).toBe(false)
    expect(adapter.last.disposed).toBe(false)
    adapter.last.queuedInputs = () => 0
    expect(await mgr.processes.sleepSession(id)).toBe(true)
  })

  it('a session whose /loop has scheduled its next wake-up stays awake until it is due, as the Claude adapter reports it', async () => {
    const id = await idleSession()
    const h = adapter.last
    const stream = new ClaudeStreamNormalizer(id)
    const turn = [
      { type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 'w1', name: 'ScheduleWakeup', input: { delaySeconds: 1200, reason: 'poll CI', prompt: '/loop poll CI' } }] } },
      { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w1', content: 'ok' }] }, tool_use_result: { scheduledFor: Date.now() + 1_200_000 } },
    ]
    for (const m of turn) for (const e of stream.push(sdk(m))) h.emit(e)
    h.emit({ type: 'turn_complete', sessionId: id })
    expect(mgr.processes.sessionIdle(id)).toEqual({ idle: false, reason: 'background' })
    expect(await mgr.processes.sleepSession(id)).toBe(false)
    expect(h.disposed).toBe(false)
    for (const m of [
      { type: 'assistant', parent_tool_use_id: null, message: { id: 'm2', role: 'assistant', content: [{ type: 'tool_use', id: 'w2', name: 'ScheduleWakeup', input: { stop: true } }] } },
      { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w2', content: 'stopped' }] }, tool_use_result: { stopped: true } },
    ]) for (const e of stream.push(sdk(m))) h.emit(e)
    h.emit({ type: 'turn_complete', sessionId: id })
    expect(await mgr.processes.sleepSession(id)).toBe(true)
  })

  const messageWhileClosing = async (close: (id: string) => Promise<unknown>) => {
    const id = await idleSession()
    const before = adapter.last.sent.length
    adapter.holdDispose()
    const closing = close(id)
    const sent = mgr.inputs.send(id, 'quick question')
    await new Promise((r) => setTimeout(r, 20))
    expect(adapter.created).toHaveLength(1)
    adapter.releaseDispose()
    await Promise.all([closing, sent])
    expect(adapter.created).toHaveLength(2)
    expect(adapter.created[0]!.sent).toHaveLength(before)
    expect(adapter.last.sent).toEqual(['quick question'])
    expect(live(id)).toBe(true)
  }

  it('a message arriving while the process is still going down waits for it, and starts exactly one new process', () =>
    messageWhileClosing((id) => mgr.processes.sleepSession(id)))

  it.each([
    ['a restart closes', (id: string) => mgr.processes.restartSession(id)],
    ['two restarts at once close', (id: string) => Promise.all([mgr.processes.restartSession(id), mgr.processes.restartSession(id)])],
  ])('a message arriving while %s the process waits for the new one, and only one starts', (_, close) => messageWhileClosing(close))

  it('mail arriving while a restart closes the process goes to the new one', async () => {
    const id = await idleSession()
    const before = adapter.last.sent.length
    adapter.holdDispose()
    const restarting = mgr.processes.restartSession(id)
    const delivered = mgr.events.deliverMail(id, { text: 'for later', line: '' })
    adapter.releaseDispose()
    await Promise.all([restarting, delivered])
    expect(adapter.created[0]!.sent).toHaveLength(before)
    expect(adapter.last.sent).toEqual(['for later'])
  })

  it('lets go of each session once when the host stops during a sweep, which goes on to its next session (#568)', async () => {
    await idleSession()
    await idleSession()
    adapter.holdDispose()
    const sleeper = new SessionSleeper({ sessions: mgr.table, processes: mgr.processes, canSleep: () => true, overrideMs: 0 })
    const sweep = sleeper.sweep()
    sleeper.stop()
    const stopped = mgr.tenure.disposeAll()
    adapter.releaseDispose()
    await Promise.all([sweep, stopped])
    expect(adapter.created.map((h) => [h.disposed, h.disposals])).toEqual([[true, 1], [true, 1]])
  })

  it('stays asleep on the next host (a restart or a swap) and wakes there on a message', async () => {
    const id = await idleSession()
    await mgr.processes.sleepSession(id)
    const next = build(store)
    expect(next.m.table.listSessions().find((s) => s.id === id)!.live).toBe(false)
    expect(adapter.created).toHaveLength(1)
    await next.m.inputs.send(id, 'back again')
    expect(adapter.last.opts.resumeExternalId).toBe(`ext-${id}`)
    expect(adapter.last.sent).toEqual(['back again'])
    await next.m.tenure.disposeAll()
  })

  it('the sleeper wired to the sessions module, as the assembly wires it: quiet sessions sleep, a session that spoke does not', async () => {
    let now = 0
    const a = await idleSession()
    const b = await idleSession()
    const sleeper = new SessionSleeper({ sessions: mgr.table, processes: mgr.processes, canSleep: (tool) => !!adapter.capabilities.sleep && tool === 'claude', now: () => now })
    for (const e of events) sleeper.observe(e)
    now += 15 * MINUTE_MS
    adapter.created.find((h) => h.sessionId === b)!.emit({ type: 'session_title', sessionId: b, title: 'still in use', auto: true })
    sleeper.observe(events.at(-1)!)
    expect(await sleeper.sweep()).toEqual([a])
    expect([live(a), live(b)]).toEqual([false, true])
  })

  function plain(o: CreateSessionOpts): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(o).map(([k, v]) => [
        k,
        typeof v === 'function' ? 'function' : k === 'centraluTools' && v ? Object.keys(v as object).sort() : v,
      ]),
    )
  }

  it('a wake starts the process with the options it was created with, and the conversation to resume', async () => {
    const p = (await trustedProject(rpc, tmpdir())) as { id: string }
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', model: 'm1', effort: 'high' })) as { id: string }
    await mgr.inputs.send(s.id, 'hello')
    adapter.last.emit({ type: 'message_delta', sessionId: s.id, role: 'assistant', text: 'hi' })
    adapter.last.emit({ type: 'turn_complete', sessionId: s.id })
    const created = adapter.last.opts
    expect(await mgr.processes.sleepSession(s.id)).toBe(true)
    await mgr.inputs.send(s.id, 'again')
    const woken = adapter.last.opts
    expect(woken).not.toBe(created)

    expect(woken.resumeExternalId).toBe(`ext-${s.id}`)
    expect(created.resumeExternalId).toBeUndefined()
    const { resumeExternalId: _a, runningCost: _c, openedWith: _e, inputs: _g, ...a } = plain(created)
    const { resumeExternalId: _b, runningCost: _d, openedWith: _f, inputs: _h, ...b } = plain(woken)
    expect(b).toEqual(a)
    expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort())
    expect(a).toMatchObject({ sessionId: s.id, model: 'm1', effort: 'high', centraluTools: ['role', 'run', 'served'] })
  })
})

describe('a parent and the agents it started (start_agent, #561)', () => {
  let w: CrossWorld
  beforeEach(async () => {
    w = await crossWorld()
    for (const a of w.adapters.values()) Object.assign(a.capabilities, { backgroundTasks: true, sleep: true })
  })
  afterEach(async () => {
    await w.dispose()
  })

  it('a parent stays awake while a child runs the turn it gave it, and may sleep once the child has answered; the child sleeps by the ordinary rule', async () => {
    const parent = await w.callerSession()
    const r = await w.mgr.children.start(parent, { task: 'write the parser' })
    expect(r).toMatchObject({ ok: true, state: 'working' })
    const child = r.ok ? r.sessionId : ''
    await w.until(() => !!w.adapters.get('claude')!.handles.get(child)?.sent.length)

    expect(w.mgr.processes.waitsOn(parent)).toEqual([child])
    expect(await w.mgr.processes.sleepSession(parent)).toBe(false)
    expect(await w.mgr.processes.sleepSession(child)).toBe(false)

    w.adapters.get('claude')!.handles.get(child)!.answer('Parser done.')
    await w.until(() => w.mgr.processes.waitsOn(parent).length === 0)
    await new Promise((res) => setTimeout(res, 20))
    w.adapters.get('claude')!.handles.get(parent)!.event({ type: 'turn_complete', sessionId: parent })
    expect(await w.mgr.processes.sleepSession(child)).toBe(true)
    expect(await w.mgr.processes.sleepSession(parent)).toBe(true)
  })
})

describe('a Codex session, on the recording of a real app-server (#2027)', () => {
  it('sleeps once quiet, its app-server ended, and the next message resumes the thread and runs its turn', async () => {
    const problems: string[] = []
    const log = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
      if (String(a[0]).startsWith(PROBLEM)) problems.push(String(a[0]))
    })
    const root = temporaryFolder('sleep-codex-')
    const cwd = join(root.path, 'resume')
    mkdirSync(cwd)
    const store = new Store()
    const events: NormalizedEvent[] = []
    const adapters = replayAdapters(REPLAYED.filter((r) => r.tool === 'codex'))
    const mgr = testHost(store, adapters, (e) => events.push(e))
    const rpc = createRpcHandler(mgr, adapters)
    try {
      const p = (await trustedProject(rpc, cwd)) as { id: string }
      const { id } = (await rpc('agents.createSession', { projectId: p.id, cwd, tool: 'codex' })) as { id: string }
      const ends = () => events.filter((e) => e.sessionId === id && e.type === 'turn_complete').length
      await mgr.inputs.send(id, 'Remember the code word: pelican. Reply with exactly: noted')
      await vi.waitFor(() => expect(ends()).toBe(1), { timeout: 10_000 * SLOW })

      let now = 0
      const sleeper = new SessionSleeper({ sessions: mgr.table, processes: mgr.processes, canSleep: (tool) => !!adapters.get(tool)?.capabilities.sleep, now: () => now })
      now += DEFAULT_SLEEP_AFTER_MINUTES * MINUTE_MS
      expect(await sleeper.sweep()).toEqual([id])
      expect(events).toContainEqual({ type: 'session_live', sessionId: id, live: false, reason: 'asleep' })
      expect(mgr.table.listSessions().find((s) => s.id === id)!.live).toBe(false)

      const before = events.length
      await mgr.inputs.send(id, 'What was the code word? Answer with the word only.')
      await vi.waitFor(() => expect(ends()).toBe(2), { timeout: 10_000 * SLOW })
      const answer = events.slice(before).flatMap((e) => (e.type === 'message_delta' && e.sessionId === id && e.role === 'assistant' ? [e.text] : [])).join('')
      expect(answer.toLowerCase()).toContain('pelican')
      expect(problems).toEqual([])
    } finally {
      await mgr.tenure.disposeAll()
      store.close()
      root.remove()
      log.mockRestore()
    }
  })
})
