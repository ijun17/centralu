import { afterEach, describe, expect, it, vi } from 'vitest'
import { SESSION_TEXTS } from './session-texts.test-helpers.js'
import type { AdapterCapabilities, NormalizedEvent, SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, EventSink, ExternalSessionSummary, HistoryMessage, SessionHandle } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { memoryUpdateFolder, recordUpdateCut, updateNote, type UpdateResumeFolder } from '../updates/updates.test-helpers.js'
import { createRpcHandler } from '../rpc.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { testHost, type TestHost } from '../test-host.js'
import { HostTenure } from './host-tenure.js'
import { TurnContinue, type TurnContinueOwn, UPDATE_SLOT_MS, UPDATE_WAKES_AT_ONCE } from './turn-continue.js'
import { eventually, quietFor, SLOW } from '../../../../tooling/test-timing.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import { SessionTable } from './session-core.js'
import { modulesOver } from './other-modules.test-helpers.js'
import { DELIVERY_STEPS } from '../mail/mail.test-helpers.js'

class Handle implements SessionHandle {
  externalId: string | null
  readonly sent: string[] = []
  constructor(
    readonly sessionId: string,
    private readonly opts: CreateSessionOpts,
    readonly emit: EventSink,
  ) {
    this.externalId = opts.resumeExternalId ?? `ext-${sessionId}`
  }
  send(text: string, opts?: { id?: string }) {
    this.sent.push(text)
    if (opts?.id) this.opts.inputs?.took([opts.id])
    this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
  }
  answer() {
    this.emit({ type: 'message_delta', sessionId: this.sessionId, role: 'assistant', text: 'on it' })
  }
  finish() {
    this.emit({ type: 'turn_complete', sessionId: this.sessionId })
  }
  interrupt() {
    this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'waiting_input', reason: 'interrupted' })
  }
  async dispose() {}
}

const known = new Set<string>()

class Adapter implements AgentAdapter {
  readonly tool: ToolName = 'claude'
  descriptor = { name: 'claude', label: 'Claude Code', mark: 'C', install: 'x', login: 'x' }
  readonly capabilities: AdapterCapabilities = {
    approvals: true, contextUsage: 'exact', resume: true, autoTitle: true, attachments: [], verbosities: [], exclusiveWriter: false, backgroundTasks: true, sleep: true,
  }
  readonly handles = new Map<string, Handle>()
  async detect() {
    return { tool: this.tool, installed: true, loggedIn: true, detail: 'fake' }
  }
  async listExternalSessions(): Promise<ExternalSessionSummary[]> {
    return [...known].map((externalId) => ({ externalId, title: 'x', updatedAt: Date.now() }))
  }
  history = async (): Promise<HistoryMessage[]> => []
  readExternalHistory() {
    return this.history()
  }
  launchSettingsFingerprint() {
    return 'v1'
  }
  async createSession(opts: CreateSessionOpts, emit: EventSink) {
    const h = new Handle(opts.sessionId, opts, emit)
    if (h.externalId) known.add(h.externalId)
    this.handles.set(opts.sessionId, h)
    return h
  }
}

const dirs: string[] = []
const dir = (prefix: string) => {
  const d = tempRoot(prefix)
  dirs.push(d)
  return d
}
const hosts: TestHost[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const m of hosts.splice(0)) await m.tenure.disposeAll()
  for (const d of dirs.splice(0)) await removeTree(d)
})

function host(store: Store, folder: UpdateResumeFolder) {
  const adapter = new Adapter()
  const events: NormalizedEvent[] = []
  const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
  const mgr = testHost(store, adapters, (e) => events.push(e), undefined, { worktreeRoot: dir('wakes-data-'), updateResume: folder })
  hosts.push(mgr)
  const session = (id: string) => mgr.table.listSessions().find((s) => s.id === id)!
  return { mgr, adapter, events, session, rpc: createRpcHandler(mgr, adapters) }
}

async function updated(cut: number, idle: number) {
  const store = new Store()
  const folder = memoryUpdateFolder()
  const a = host(store, folder)
  const ids = { cut: [] as string[], idle: [] as string[] }
  for (let i = 0; i < cut + idle; i++) {
    const p = (await trustedProject(a.rpc, dir(`wakes-p${i}-`))) as { id: string }
    const s = (await a.rpc('agents.createSession', { projectId: p.id, cwd: dir(`wakes-c${i}-`), tool: 'claude' })) as { id: string }
    await a.mgr.inputs.send(s.id, 'hello')
    const h = a.adapter.handles.get(s.id)!
    if (i < cut) {
      ids.cut.push(s.id)
      continue
    }
    h.emit({ type: 'background_tasks', sessionId: s.id, live: [{ id: `t${i}`, kind: 'shell', description: 'dev server', status: 'running' }] })
    h.finish()
    ids.idle.push(s.id)
  }
  a.mgr.tenure.stopForUpdate()
  await a.mgr.tenure.disposeAll()
  hosts.splice(hosts.indexOf(a.mgr), 1)
  return { store, folder, ids, all: [...ids.cut, ...ids.idle] }
}

function heldHistory(b: ReturnType<typeof host>) {
  let read = () => {}
  const reading = new Promise<void>((begun) => {
    b.adapter.history = () => (begun(), new Promise((r) => (read = () => r([{ role: 'user', text: 'hello' }, { role: 'assistant', text: 'half an answer' }]))))
  })
  return { reading, read: () => read() }
}

async function wakingOne(cut: 0 | 1) {
  const { store, folder, all } = await updated(cut, 1 - cut)
  const b = host(store, folder)
  const history = heldHistory(b)
  await history.reading
  const id = all[0]!
  const wokenUp = async () => {
    const up = b.mgr.processes.resumeSession(id)
    history.read()
    await up
    await new Promise(setImmediate)
  }
  return { b, id, folder, handle: b.adapter.handles.get(id)!, wokenUp }
}

const waking = (b: ReturnType<typeof host>, answered: Set<string>) => [...b.adapter.handles.values()].filter((h) => h.sent.length > 0 && !answered.has(h.sessionId))

function engine(n: number) {
  const meta = new Map<string, SessionInfo>()
  const sent: string[] = []
  const steps: string[] = []
  const core = { adapters: new Map(), emit: () => {}, isLive: () => true, meta, sessionTexts: SESSION_TEXTS, store: {} as Store, writeSession: new SessionTable().writeSession }
  const own: TurnContinueOwn = {
    context: { selfCompaction: { compactTurn: () => false } as unknown as TurnContinueOwn['context']['selfCompaction'] },
    events: {
      onEvent: () => {},
      deliverMail: async (id, _input, o) => {
        sent.push(id)
        o?.atRest()
      },
    },
    tenure: { disposing: false, leavingForUpdate: () => false, updateStep: (c, step) => void steps.push(`${c.sessionId}:${step}`) },
    processes: { sleepSession: async () => false },
    signIns: { signedInAgain: async () => false },
  }
  const engine = new TurnContinue(core, () => own, modulesOver({ mail: DELIVERY_STEPS, updates: { updateNote } }))
  const ids = Array.from({ length: n }, (_, i) => `s${i}`)
  for (const id of ids) meta.set(id, { id, state: 'idle' } as SessionInfo)
  engine.queueAfterUpdate(ids.map((sessionId) => ({ sessionId, turn: false, stopped: null })))
  engine.wakeAfterUpdate()
  return { engine, meta, sent, steps, ids }
}

describe('the sessions an update stopped wake a few at a time (#1913)', { timeout: 30_000 * SLOW }, () => {
  it.each<[string, (h: Handle, mgr: TestHost) => void]>([
    ['', () => {}],
    [', its tool having ended a turn of its own', (h) => h.finish()],
    [', a newer message having gone back to the person (#3155)', (h, mgr) => mgr.events.turnStarts.given(h.sessionId, 'newer', 'person', 1, true)],
  ])('a turn an update cut goes on after a second update that came while its session still read its history%s', async (_, before) => {
    const { store, folder, ids } = await updated(1, 0)
    const id = ids.cut[0]!
    const second = host(store, folder)
    const history = heldHistory(second)
    await history.reading
    before(second.adapter.handles.get(id)!, second.mgr)
    second.mgr.tenure.stopForUpdate()
    const leaving = second.mgr.tenure.disposeAll()
    await new Promise(setImmediate)
    history.read()
    await leaving
    hosts.splice(hosts.indexOf(second.mgr), 1)
    const third = host(store, folder)
    await eventually(() => third.adapter.handles.get(id)?.sent.length === 1)
  })

  it(`never has more than ${UPDATE_WAKES_AT_ONCE} waiting for their first answer, cut turns first, and wakes every one in the end`, async () => {
    const { store, folder, ids, all } = await updated(2, 3)
    const b = host(store, folder)
    const answered = new Set<string>()
    const order: string[] = []
    let most = 0
    while (answered.size < all.length) {
      await eventually(() => waking(b, answered).length === Math.min(UPDATE_WAKES_AT_ONCE, all.length - answered.size))
      await new Promise((r) => setTimeout(r, 0))
      const now = waking(b, answered)
      most = Math.max(most, now.length)
      for (const h of now) if (!order.includes(h.sessionId)) order.push(h.sessionId)
      const first = now[0]!
      answered.add(first.sessionId)
      first.answer()
    }
    expect(most).toBe(UPDATE_WAKES_AT_ONCE)
    expect(order.slice(0, UPDATE_WAKES_AT_ONCE)).toEqual(expect.arrayContaining(ids.cut))
    expect(new Set(order)).toEqual(new Set(all))
    for (const id of all) expect(b.adapter.handles.get(id)!.sent).toHaveLength(1)
    await eventually(() => folder.files.size === 0)
  })

  it('wakes none until the host starts its programs, the sessions being listed before (#3188)', async () => {
    const { store, folder, ids } = await updated(1, 1)
    const held = vi.spyOn(HostTenure.prototype, 'startPrograms').mockImplementation(() => {})
    const b = host(store, folder)
    expect(b.mgr.table.listSessions()).toHaveLength(2)
    await quietFor(50)
    expect(b.adapter.handles.size).toBe(0)
    held.mockRestore()
    b.mgr.tenure.startPrograms()
    await eventually(() => [...ids.cut, ...ids.idle].every((id) => b.adapter.handles.get(id)?.sent.length === 1))
  })

  it('frees a slot when the person stops a woken turn before it answered', async () => {
    const { store, folder, all } = await updated(0, UPDATE_WAKES_AT_ONCE + 1)
    const b = host(store, folder)
    await eventually(() => waking(b, new Set()).length === UPDATE_WAKES_AT_ONCE)
    await b.rpc('agents.interrupt', { sessionId: waking(b, new Set())[0]!.sessionId })
    await eventually(() => all.every((id) => (b.adapter.handles.get(id)?.sent.length ?? 0) === 1))
  })

  it("keeps the slot over a resumed process's own turn end with no request: the burst is the note's request (engine)", async () => {
    const e = engine(UPDATE_WAKES_AT_ONCE + 1)
    await eventually(() => e.sent.length === UPDATE_WAKES_AT_ONCE && e.steps.filter((x) => x.endsWith(':sent')).length === UPDATE_WAKES_AT_ONCE)
    e.engine.observe({ type: 'turn_complete', sessionId: 's0' })
    expect(e.sent).toHaveLength(UPDATE_WAKES_AT_ONCE)
    e.engine.observe({ type: 'usage_update', sessionId: 's0', tokens: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 } })
    expect(e.sent).toEqual(e.ids)
  })

  it('counts the slots again when a wake ends at once inside the pump: a session gone first does not let a fourth in (engine)', async () => {
    const e = engine(UPDATE_WAKES_AT_ONCE + 2)
    e.meta.delete('s0')
    await eventually(() => e.steps.includes('s0:dropped') && e.sent.length === UPDATE_WAKES_AT_ONCE)
    await new Promise((r) => setTimeout(r, 0))
    expect(e.sent).toEqual(['s1', 's2', 's3'])
  })

  it("leaves a session at rest its note when the person presses Stop on it: only a cut turn's wait is ended (engine)", async () => {
    const e = engine(UPDATE_WAKES_AT_ONCE + 1)
    await eventually(() => e.sent.length === UPDATE_WAKES_AT_ONCE)
    expect(e.engine.cancel('s3')).toBe(null)
    e.engine.observe({ type: 'message_delta', sessionId: 's0', role: 'assistant', text: 'on it' })
    expect(e.sent).toEqual(e.ids)
  })

  it('drops a queued wake when its session goes to the trash, and lets the next one in (engine)', async () => {
    const e = engine(UPDATE_WAKES_AT_ONCE + 2)
    await eventually(() => e.sent.length === UPDATE_WAKES_AT_ONCE)
    e.engine.forget('s3')
    expect(e.steps).toContain('s3:dropped')
    e.engine.observe({ type: 'message_delta', sessionId: 's0', role: 'assistant', text: 'on it' })
    expect(e.sent).toEqual(['s0', 's1', 's2', 's4'])
  })

  it('gives a slot up when the woken session says nothing for UPDATE_SLOT_MS, its wake going on (engine)', async () => {
    vi.useFakeTimers()
    try {
      const e = engine(UPDATE_WAKES_AT_ONCE + 1)
      await vi.advanceTimersByTimeAsync(0)
      expect(e.sent).toHaveLength(UPDATE_WAKES_AT_ONCE)
      await vi.advanceTimersByTimeAsync(UPDATE_SLOT_MS - 1)
      expect(e.sent).toHaveLength(UPDATE_WAKES_AT_ONCE)
      await vi.advanceTimersByTimeAsync(1)
      expect(e.sent).toEqual(e.ids)
    } finally {
      vi.useRealTimers()
    }
  })

  it("sends a queued session's note at once when the person writes to it, outside the queue", async () => {
    const { store, folder, ids } = await updated(0, UPDATE_WAKES_AT_ONCE + 1)
    const b = host(store, folder)
    await eventually(() => waking(b, new Set()).length === UPDATE_WAKES_AT_ONCE)
    const queued = ids.idle.find((id) => !b.adapter.handles.get(id)?.sent.length)!
    await b.mgr.inputs.send(queued, 'what was that?')
    const h = b.adapter.handles.get(queued)!
    await eventually(() => h.sent.length === 2)
    expect(h.sent.some((t) => t.includes('the update stopped the background work'))).toBe(true)
    expect(h.sent).toContain('what was that?')
  })

  it('takes a Stop on a queued session at rest, with no process yet, and still sends its note', async () => {
    const { store, folder, ids } = await updated(0, UPDATE_WAKES_AT_ONCE + 1)
    const b = host(store, folder)
    await eventually(() => waking(b, new Set()).length === UPDATE_WAKES_AT_ONCE)
    const queued = ids.idle.find((id) => !b.adapter.handles.get(id))!
    await b.rpc('agents.interrupt', { sessionId: queued })
    for (const h of waking(b, new Set())) h.answer()
    await eventually(() => b.adapter.handles.get(queued)?.sent.length === 1)
  })

  it('lists a woken session again when a second update stops it before its first answer, and the next host notes it once', async () => {
    const { store, folder, ids, all } = await updated(1, 1)
    const b = host(store, folder)
    await eventually(() => waking(b, new Set()).length === 2)
    for (const h of waking(b, new Set())) h.finish()
    await eventually(() => all.every((id) => b.session(id).state !== 'working'))
    b.mgr.tenure.stopForUpdate()
    await b.mgr.tenure.disposeAll()
    const c = host(store, folder)
    await eventually(() => all.every((id) => c.adapter.handles.get(id)?.sent.length === 1))
    expect(c.adapter.handles.get(ids.cut[0]!)!.sent[0]).toContain('was updated while your turn was running')
    expect(c.adapter.handles.get(ids.idle[0]!)!.sent[0]).toContain('the update stopped the background work')
    for (const id of all) c.adapter.handles.get(id)!.answer()
    await eventually(() => folder.files.size === 0)
    for (const id of all) expect(c.adapter.handles.get(id)!.sent).toHaveLength(1)
  })

  it('ends the wait of a queued cut turn the person stops: at rest, not continued, and its list goes', async () => {
    const { store, folder, ids } = await updated(UPDATE_WAKES_AT_ONCE + 1, 0)
    const b = host(store, folder)
    await eventually(() => waking(b, new Set()).length === UPDATE_WAKES_AT_ONCE)
    const queued = ids.cut.find((id) => !b.adapter.handles.get(id)?.sent.length)!
    expect(b.session(queued).state).toBe('working')
    await b.rpc('agents.interrupt', { sessionId: queued })
    expect(b.session(queued).state).not.toBe('working')
    for (const h of waking(b, new Set())) h.answer()
    await eventually(() => folder.files.size === 0)
    expect(b.adapter.handles.get(queued)?.sent ?? []).toEqual([])
  })

  it('does not continue a queued cut turn the person stopped when a second update stops the host before its slot came (#2264 review)', async () => {
    const { store, folder, ids } = await updated(UPDATE_WAKES_AT_ONCE + 2, 0)
    const b = host(store, folder)
    await eventually(() => waking(b, new Set()).length === UPDATE_WAKES_AT_ONCE)
    const [stopped, queued] = ids.cut.filter((id) => !b.adapter.handles.get(id)?.sent.length)
    await b.rpc('agents.interrupt', { sessionId: stopped })
    expect(b.mgr.tenure.updateContinued().map((c) => c.sessionId)).not.toContain(stopped)
    b.mgr.tenure.stopForUpdate()
    await b.mgr.tenure.disposeAll()
    const c = host(store, folder)
    const goOn = ids.cut.filter((id) => id !== stopped)
    expect(goOn).toContain(queued)
    expect(c.session(stopped!).state).not.toBe('working')
    const answered = new Set<string>()
    while (answered.size < goOn.length) {
      await eventually(() => waking(c, answered).length > 0)
      for (const h of waking(c, answered)) {
        answered.add(h.sessionId)
        h.answer()
      }
    }
    expect(answered).toEqual(new Set(goOn))
    await eventually(() => folder.files.size === 0)
    expect(c.adapter.handles.get(stopped!)?.sent ?? []).toEqual([])
  })

  it('does not continue a woken entry the person stopped while it was queued, though its list still names others (#2264 re-check)', async () => {
    const { store, folder, all } = await updated(UPDATE_WAKES_AT_ONCE + 2, 0)
    folder.files.clear()
    for (const s of store.sessions.listSessions()) store.sessions.upsertSession({ ...s, state: 'waiting_input' })
    recordUpdateCut(folder, all.map((id) => ({ id, seq: store.messages.nextSeq(id) - 1, woken: true as const })))
    const c = host(store, folder)
    await eventually(() => waking(c, new Set()).length === UPDATE_WAKES_AT_ONCE)
    const [stopped, other] = all.filter((id) => !c.adapter.handles.get(id)?.sent.length)
    expect(c.session(stopped!).state).toBe('working')
    await c.rpc('agents.interrupt', { sessionId: stopped })
    expect(folder.turns()!.map((t) => t.id)).not.toContain(stopped)
    expect(folder.turns()!.map((t) => t.id)).toContain(other)
    await c.mgr.tenure.disposeAll()
    hosts.splice(hosts.indexOf(c.mgr), 1)
    const d = host(store, folder)
    await eventually(() => d.adapter.handles.get(other!)?.sent.length === 1)
    expect(d.adapter.handles.get(stopped!)?.sent ?? []).toEqual([])
    expect(d.session(stopped!).state).not.toBe('working')
  })

  it('does not continue a session in error from a woken entry, and deals with the entry (#2264 re-check)', async () => {
    const { store, folder, all } = await updated(2, 0)
    const [failed, fine] = all
    folder.files.clear()
    for (const s of store.sessions.listSessions()) store.sessions.upsertSession({ ...s, state: s.id === failed ? 'error' : 'waiting_input' })
    recordUpdateCut(folder, all.map((id) => ({ id, seq: store.messages.nextSeq(id) - 1, woken: true as const })))
    const c = host(store, folder)
    await eventually(() => c.adapter.handles.get(fine!)?.sent.length === 1)
    c.adapter.handles.get(fine!)!.answer()
    await eventually(() => folder.files.size === 0)
    expect(c.adapter.handles.get(failed!)?.sent ?? []).toEqual([])
    expect(c.session(failed!).state).toBe('error')
  })

  it('leaves the ones still queued to the host after a second update, which wakes them once', async () => {
    const { store, folder, ids } = await updated(0, UPDATE_WAKES_AT_ONCE + 2)
    const b = host(store, folder)
    await eventually(() => waking(b, new Set()).length === UPDATE_WAKES_AT_ONCE)
    const woken = new Set(waking(b, new Set()).map((h) => h.sessionId))
    b.mgr.tenure.stopForUpdate()
    await b.mgr.tenure.disposeAll()
    const c = host(store, folder)
    await eventually(() => [...woken].every((id) => c.adapter.handles.get(id)?.sent.length === 1))
    for (const id of woken) {
      expect(c.adapter.handles.get(id)!.sent[0]).toContain('was updated while your turn was running')
      c.adapter.handles.get(id)!.answer()
    }
    const rest = ids.idle.filter((id) => !woken.has(id))
    await eventually(() => rest.every((id) => c.adapter.handles.get(id)?.sent.length === 1))
    for (const id of rest) expect(c.adapter.handles.get(id)!.sent[0]).toContain('the update stopped the background work')
  })
})

describe('a cut turn whose tool ends a turn of its own while its session wakes (#3149)', { timeout: 30_000 * SLOW }, () => {
  it.each<[string, (h: Handle) => void]>([
    ['with no request', (h) => h.finish()],
    [
      'that answered a notification of its own',
      (h) => {
        h.emit({ type: 'state_change', sessionId: h.sessionId, state: 'working' })
        h.answer()
        h.finish()
      },
    ],
  ])('goes on once, and its real end is the one an update cut: a turn %s', async (_, ownTurn) => {
    const { b, id, folder, handle, wokenUp } = await wakingOne(1)
    ownTurn(handle)
    await wokenUp()
    expect(handle.sent).toEqual([expect.stringContaining('was updated while your turn was running')])
    expect(b.session(id).state).toBe('working')
    expect(b.events.filter((e) => e.type === 'notice' && e.text.includes('Centralu continued it'))).toHaveLength(1)
    handle.answer()
    handle.finish()
    expect(b.events.filter((e) => e.type === 'turn_complete').at(-1)).toMatchObject({ turn: { cut: true } })
    await eventually(() => folder.files.size === 0)
    expect(handle.sent).toHaveLength(1)
  })

  it.each<[string, number, (h: Handle) => void]>([
    ['goes on when it was still queued for its slot', 1, (h) => h.finish()],
    [
      'is not continued from its queue once it failed, though it works again before its slot comes',
      0,
      (h) => {
        h.emit({ type: 'error', sessionId: h.sessionId, error: { code: 'internal', message: 'signed out', retryable: false } })
        h.emit({ type: 'state_change', sessionId: h.sessionId, state: 'working' })
      },
    ],
  ])('%s', async (_, notes, meanwhile) => {
    const { store, folder, ids } = await updated(UPDATE_WAKES_AT_ONCE + 1, 0)
    const b = host(store, folder)
    await eventually(() => waking(b, new Set()).length === UPDATE_WAKES_AT_ONCE)
    const queued = ids.cut.find((id) => !b.adapter.handles.get(id))!
    await b.mgr.processes.resumeSession(queued)
    const handle = b.adapter.handles.get(queued)!
    meanwhile(handle)
    for (const h of waking(b, new Set())) h.answer()
    await eventually(() => folder.files.size === 0)
    expect(handle.sent).toHaveLength(notes)
  })

  it.each<[string, SessionInfo['state'], (b: ReturnType<typeof host>, h: Handle) => unknown]>([
    ['the person stops it', 'waiting_input', (b, h) => (h.finish(), b.rpc('agents.interrupt', { sessionId: h.sessionId }))],
    ['it fails', 'error', (_, h) => h.emit({ type: 'error', sessionId: h.sessionId, error: { code: 'internal', message: 'signed out', retryable: false } })],
    ['it meets a usage limit', 'limited', (_, h) => h.emit({ type: 'limit_reached', sessionId: h.sessionId })],
  ])('is not continued when %s, and the log says so', async (_, state, stop) => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { b, id, folder, handle, wokenUp } = await wakingOne(1)
    await stop(b, handle)
    await wokenUp()
    expect(handle.sent).toEqual([])
    expect(b.session(id).state).toBe(state)
    expect(said.mock.calls.filter(([line]) => String(line).includes('the turn an update ended is not continued'))).toHaveLength(1)
    expect(folder.files.size).toBe(0)
  })

  it.each<[string, 0 | 1, string[] | undefined]>([
    ['only lost background work waits to be told', 0, undefined],
    ['the turn that ended had taken an input', 1, ['an input']],
  ])('hides no real turn end: %s', async (_, cut, taken) => {
    const { b, id, handle, wokenUp } = await wakingOne(cut)
    Object.assign(handle, { turnInputs: () => taken })
    const seen: string[] = []
    b.mgr.inputs.turnObservers.set(id, new Set([{ onEvent: (e: NormalizedEvent) => seen.push(e.type), fail: () => {} } as never]))
    handle.emit({ type: 'state_change', sessionId: id, state: 'working' })
    handle.answer()
    handle.finish()
    expect(seen).toContain('turn_complete')
    b.mgr.inputs.turnObservers.delete(id)
    await wokenUp()
    expect(handle.sent).toHaveLength(1)
  })
})
