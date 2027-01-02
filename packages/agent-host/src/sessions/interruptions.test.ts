import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { inInbox, type AdapterCapabilities, type Interruption, type NormalizedEvent, type ToolName } from '@cc/protocol'
import { INTERRUPTED_BY_TOOL, type AgentAdapter, type CreateSessionOpts, type EventSink, type SessionHandle } from '../adapters/contract.js'
import { MidTurnLedger } from '../adapters/core/mid-turn-ledger.js'
import { QUEUED_AT_STOP, undeliveredNotice } from '../adapters/session-kit.js'
import { Store } from '../dev-services/store.js'
import { addressOf, wireHostMail } from './host-mail.test-helpers.js'
import { PERSON } from '../kernel/address.js'
import type { UpdateResumeFolder } from '../updates/updates.test-helpers.js'
import { memoryUpdateFolder } from '../updates/updates.test-helpers.js'
import { HOST_FAMILY } from '../os/real.js'
import { usageLimit } from '../adapters/usage-limit.js'
import { isNetworkFailure } from './error-kind.js'
import { RECONNECTING_FLAG_MS, interruptionAfter, stopOf } from './interruptions.js'
import { testHost, type TestHost } from '../test-host.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { trustedProject } from './trusted-project.test-helpers.js'

describe('which failures the network caused', () => {
  it.each([
    'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)',
    "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)",
    'API Error: No response from API (waited 3m). If a proxy or gateway on your network holds responses until they complete, raise API_TIMEOUT_MS',
    'API Error: Connection lost while your computer was asleep',
    'API Error: Your computer went to sleep mid-response. The response above may be incomplete.',
    'API Error: Request timed out.',
    'API Error: fetch failed',
    'API Error: Connection dropped (ECONNRESET)',
    'API Error: Connection dropped (UND_ERR_SOCKET)',
    'API Error: No internet route — check your connection or VPN (ENETUNREACH)',
    'API Error: Unable to connect to API. Check your internet connection',
    'API Error: Request timed out. Check your internet connection and proxy settings',
    'stream disconnected before completion: failed to lookup address information: nodename nor servname provided, or not known',
    'stream disconnected before completion: Transport error: network error: error decoding response body',
    'Reconnecting... waiting for network (Connection failed: error sending request)',
  ])('network: %s', (message) => {
    expect(isNetworkFailure(message)).toBe(true)
  })

  it.each([
    'unexpected status 401 Unauthorized: Unknown error, url: https://api.openai.com/v1/responses',
    "The 'opus[1m]' model is not supported",
    'Turn failed: error_max_turns',
    'Could not stop: the turn already ended',
    'Claude Code process exited with code 1. stderr: TypeError: fetch failed (ECONNREFUSED)',
    'MCP error -32000: Connection closed',
    'API Error: Unable to connect to API: SSL certificate verification failed. Check your proxy or corporate SSL certificates',
    'WebFetch: fetch failed for https://example.com',
    'Bash failed: network error while installing packages',
  ])('not the network, since continuing would fail the same way: %s', (message) => {
    expect(isNetworkFailure(message)).toBe(false)
  })
})

class Handle implements SessionHandle {
  externalId: string | null
  sent: string[] = []
  constructor(
    readonly sessionId: string,
    readonly opts: CreateSessionOpts,
    readonly emit: EventSink,
  ) {
    this.externalId = opts.resumeExternalId ?? `ext-${sessionId}`
  }
  send(text: string, opts?: { id?: string }) {
    this.sent.push(text)
    if (opts?.id) this.opts.inputs?.took([opts.id])
    this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
  }
  answer(text: string) {
    this.emit({ type: 'message_delta', sessionId: this.sessionId, role: 'assistant', text })
    this.emit({ type: 'turn_complete', sessionId: this.sessionId })
  }
  ownTurnFails(message: string) {
    this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
    this.emit({ type: 'message_delta', sessionId: this.sessionId, role: 'assistant', text: 'checking the build' })
    this.emit({ type: 'error', sessionId: this.sessionId, error: { code: 'internal', message, retryable: true } })
  }
  interrupt() {}
  async dispose() {}
}

class OpeningHandle extends Handle {
  readonly ledger = new MidTurnLedger(this.sessionId, this.emit, {
    label: 'Tool',
    open: () => new Promise<void>(() => {}),
    interrupt: async () => {},
    releaseCards() {},
    connectionEnded() {},
  }, this.opts.inputs)
  readonly given: string[] = []
  override send(text: string, opts?: { id?: string }) {
    this.given.push(opts?.id ?? '')
    this.ledger.send(text, opts?.id)
  }
  override interrupt() {
    this.ledger.stopByPerson()
  }
  override dispose() {
    return this.ledger.dispose()
  }
}

const planLimit = (sessionId: string, message: string): NormalizedEvent => ({ type: 'error', sessionId, error: { code: 'internal', message, retryable: false, data: usageLimit(message, false) } })

class Adapter implements AgentAdapter {
  opening = false
  refuses = false

  descriptor = { name: 'claude', label: 'Claude Code', mark: 'C', install: 'x', login: 'x' }
  readonly capabilities: AdapterCapabilities = {
    verbosities: [], exclusiveWriter: false,
  }
  handles = new Map<string, Handle>()
  constructor(readonly tool: ToolName = 'claude') {}
  async detect() {
    return { tool: this.tool, installed: true, loggedIn: true, detail: 'fake' }
  }
  async createSession(opts: CreateSessionOpts, emit: EventSink) {
    if (this.refuses) throw new Error('the tool did not start')
    const h = new (this.opening ? OpeningHandle : Handle)(opts.sessionId, opts, emit)
    this.handles.set(opts.sessionId, h)
    return h
  }
}

const ECONNREFUSED = 'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)'

let store: Store
let root: string
let events: NormalizedEvent[]
const hosts: TestHost[] = []

beforeEach(() => {
  store = new Store()
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-interruptions-')))
  events = []
})
afterEach(async () => {
  vi.useRealTimers()
  for (const mgr of hosts.splice(0)) await mgr.tenure.disposeAll()
  store.close()
  rmSync(root, { recursive: true, force: true })
})

function host(o: { updateResume?: UpdateResumeFolder } = {}) {
  const claude = new Adapter()
  const codex = new Adapter('codex')
  const adapters = new Map<ToolName, AgentAdapter>([claude, codex, new Adapter('grok')].map((x) => [x.tool, x]))
  const mgr = testHost(store, adapters, (e) => events.push(e), undefined, {
    worktreeRoot: join(root, 'worktrees'),
    ...(o.updateResume ? { updateResume: o.updateResume } : {}),
  })
  mgr.merges.prLookup = async () => null
  mgr.preferences.store.setUiPreferences({ continueOnNetwork: false, continueAfterLimit: false })
  hosts.push(mgr)
  return { mgr, claude, codex }
}

async function parentAndChild(h: ReturnType<typeof host>) {
  const project = await trustedProject(h.mgr, root)
  h.mgr.projects.registry.setProjectTrusted(project.id, true)
  const parent = (await h.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude' })).id
  const started = await h.mgr.children.start(parent, { task: 'fix the sidebar indent' })
  if (!started.ok) throw new Error(started.error)
  return { parent, child: started.sessionId, project }
}

const noticesTo = (session: string) => store.mailbox.messages.feedOf(addressOf(session), { limit: 500 }).filter((m) => m.sender === 'centralu' && m.kind === 'notice')
const taskTo = (parent: string, child: string) => {
  const task = store.mailbox.messages.feedOf(addressOf(child), { limit: 50 }).find((m) => m.sender === addressOf(parent) && m.needsReply)!
  return { task, row: store.mailbox.messages.recipient(task.id, addressOf(child))! }
}
const startNoticesRan = () => new Promise<void>((r) => setTimeout(() => setImmediate(r), 0))
const cutEnds = (id: string) => events.filter((e) => e.type === 'turn_complete' && e.sessionId === id && (e as { turn?: { cut?: true } }).turn?.cut === true)
const info = (h: ReturnType<typeof host>, id: string) => h.mgr.table.listSessions().find((s) => s.id === id)!
const interruptions = (id: string) => events.filter((e) => e.type === 'interruption' && e.sessionId === id)

describe('a turn the network stopped (#698)', () => {
  it("2026-10-15: a child's own turn fails with ECONNREFUSED: it is marked network, and the reply it owes stays open, with no notice", async () => {
    const a = host()
    wireHostMail(a.mgr, store)
    const { parent, child } = await parentAndChild(a)
    const kid = a.claude.handles.get(child)!
    kid.answer('waiting on pnpm verify with a Monitor')
    await eventually(() => info(a, child).state !== 'working')

    kid.ownTurnFails(ECONNREFUSED)
    expect(info(a, child)).toMatchObject({ state: 'error', interruption: { reason: 'network', detail: ECONNREFUSED } })
    const types = events.filter((e) => e.sessionId === child).map((e) => e.type)
    expect(types.slice(-2)).toEqual(['interruption', 'error'])
    expect(interruptions(child).at(-1)).toMatchObject({ interruption: { reason: 'network' } })
    await startNoticesRan()
    expect(taskTo(parent, child).row.settled).toBeNull()
    expect(noticesTo(parent)).toEqual([])
    expect(a.claude.handles.get(parent)!.sent).toEqual([])
  })

  it("a child's lost sign-in keeps the reply it owes open too, with no notice (#3484)", async () => {
    const a = host()
    wireHostMail(a.mgr, store)
    const { parent, child } = await parentAndChild(a)
    const kid = a.claude.handles.get(child)!
    kid.answer('done')
    await eventually(() => info(a, child).state !== 'working')
    a.mgr.events.onEvent({ type: 'state_change', sessionId: child, state: 'working' })
    a.mgr.events.onEvent({ type: 'error', sessionId: child, error: { code: 'not_logged_in', message: 'Login expired', retryable: false } })
    expect(info(a, child)).toMatchObject({ state: 'error', interruption: { reason: 'sign_in', detail: 'Login expired' } })
    await startNoticesRan()
    expect(taskTo(parent, child).row.settled).toBeNull()
    expect(noticesTo(parent)).toEqual([])
  })

  it('is kept across a restart, and cleared when the session works again', async () => {
    const a = host()
    const project = await trustedProject(a.mgr, root)
    const s = await a.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude' })
    await a.mgr.inputs.send(s.id, 'go')
    a.claude.handles.get(s.id)!.ownTurnFails(ECONNREFUSED)
    expect(store.sessions.listSessions().find((x) => x.id === s.id)?.interruption).toMatchObject({ reason: 'network' })

    await a.mgr.inputs.send(s.id, 'Continue where you stopped.')
    expect(info(a, s.id).interruption).toBeNull()
    expect(interruptions(s.id).at(-1)).toMatchObject({ interruption: null })
    expect(store.sessions.listSessions().find((x) => x.id === s.id)?.interruption).toBeNull()
  })

  it('an error the network did not cause leaves no interruption, and the reply it owes ends with a notice to its parent, saying it failed', async () => {
    const a = host()
    wireHostMail(a.mgr, store)
    const { parent, child } = await parentAndChild(a)
    const kid = a.claude.handles.get(child)!
    kid.answer('done')
    await eventually(() => info(a, child).state !== 'working')
    kid.ownTurnFails('unexpected status 401 Unauthorized')
    expect(info(a, child)).toMatchObject({ state: 'error', interruption: null })
    const { task, row } = taskTo(parent, child)
    expect(row.settled).toBe('done')
    const [told, ...more] = noticesTo(parent)
    expect(more).toEqual([])
    expect(told!.body).toContain(`stopped (it failed: unexpected status 401 Unauthorized) without answering your ${task.id}`)
  })
})

describe('the text of the error a turn ended with (#2985)', () => {
  it('is in the list without the stderr, after a restart too, and is gone once the session works again', async () => {
    const a = host()
    const project = await trustedProject(a.mgr, root)
    const s = await a.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude' })
    await a.mgr.inputs.send(s.id, 'go')
    a.claude.handles.get(s.id)!.ownTurnFails('unexpected status 401 Unauthorized. stderr: noise')
    const failed = { state: 'error', lastError: 'unexpected status 401 Unauthorized.' }
    expect(info(a, s.id)).toMatchObject(failed)

    const b = host()
    expect(info(b, s.id)).toMatchObject(failed)
    await b.mgr.inputs.send(s.id, 'try again')
    expect(info(b, s.id)).toMatchObject({ state: 'working', lastError: null })
  })
})

describe('errors that did not end a running turn (#698)', () => {
  it('a crash is not a network stop, whatever its stderr says', async () => {
    const a = host()
    const project = await trustedProject(a.mgr, root)
    const s = await a.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude' })
    await a.mgr.inputs.send(s.id, 'go')
    a.claude.handles.get(s.id)!.emit({ type: 'error', sessionId: s.id, error: { code: 'adapter_crashed', message: `${ECONNREFUSED}. stderr: fetch failed`, retryable: true } })
    expect(info(a, s.id).interruption ?? null).toBeNull()
    expect(interruptions(s.id)).toEqual([])
  })

  it('an error at rest stops no turn, so it offers nothing to continue', async () => {
    const a = host()
    const project = await trustedProject(a.mgr, root)
    const s = await a.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude' })
    await a.mgr.inputs.send(s.id, 'go')
    a.claude.handles.get(s.id)!.answer('done')
    a.claude.handles.get(s.id)!.emit({ type: 'error', sessionId: s.id, error: { code: 'internal', message: ECONNREFUSED, retryable: true } })
    expect(info(a, s.id)).toMatchObject({ state: 'error', interruption: null })
    expect(interruptions(s.id)).toEqual([])
  })
})

describe('a turn its tool interrupted (#698)', () => {
  it('ends nothing: the reply it owes stays open, and its parent is told nothing', async () => {
    const a = host()
    wireHostMail(a.mgr, store)
    const { parent, child } = await parentAndChild(a)
    a.claude.handles.get(child)!.emit({ type: 'state_change', sessionId: child, state: 'waiting_input', reason: INTERRUPTED_BY_TOOL })
    expect(info(a, child).interruption).toMatchObject({ reason: 'interrupted' })
    await startNoticesRan()
    expect(taskTo(parent, child).row.settled).toBeNull()
    expect(noticesTo(parent)).toEqual([])
  })

  it('stays marked when output comes after it: only a new turn clears it (#1830)', async () => {
    const a = host()
    wireHostMail(a.mgr, store)
    const { child } = await parentAndChild(a)
    const h = a.claude.handles.get(child)!
    h.emit({ type: 'state_change', sessionId: child, state: 'waiting_input', reason: INTERRUPTED_BY_TOOL })
    h.emit({ type: 'message_delta', sessionId: child, role: 'assistant', text: 'late' })
    expect(info(a, child)).toMatchObject({ state: 'waiting_input', interruption: { reason: 'interrupted' } })
    h.emit({ type: 'state_change', sessionId: child, state: 'working' })
    expect(info(a, child).interruption ?? null).toBeNull()
  })

  it("the person's Stop is not an interruption to flag: they know", async () => {
    const a = host()
    const project = await trustedProject(a.mgr, root)
    const s = await a.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude' })
    await a.mgr.inputs.send(s.id, 'go')
    a.claude.handles.get(s.id)!.emit({ type: 'state_change', sessionId: s.id, state: 'waiting_input', reason: 'interrupted' })
    expect(info(a, s.id).interruption ?? null).toBeNull()
    expect(interruptions(s.id)).toEqual([])
  })

  it('a Stop that dropped a queued message rests where its last event says, in the list and the store (#2696)', async () => {
    const a = host()
    const project = await trustedProject(a.mgr, root)
    const s = await a.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude' })
    await a.mgr.inputs.send(s.id, 'go')
    const h = a.claude.handles.get(s.id)!
    h.emit(undeliveredNotice(s.id, 1, QUEUED_AT_STOP, ['then this'])!)
    h.emit({ type: 'state_change', sessionId: s.id, state: 'waiting_input', reason: 'interrupted' })
    expect(info(a, s.id).state).toBe('waiting_input')
    expect(store.sessions.listSessions().find((x) => x.id === s.id)?.state).toBe('waiting_input')
  })
})

describe('a message the process closed on (#3111)', () => {
  const opening = async (fromPerson: boolean) => {
    const a = host()
    const project = await trustedProject(a.mgr, root)
    const { id } = await a.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude' })
    await a.mgr.inputs.send(id, 'go')
    a.claude.handles.get(id)!.answer('done')
    a.claude.opening = true
    await a.mgr.processes.restartSession(id)
    a.claude.opening = false
    await a.mgr.inputs.send(id, 'and the docs', undefined, { fromPerson })
    events = []
    return { a, id, h: a.claude.handles.get(id) as OpeningHandle }
  }

  it('is in the Inbox when the conversation was still opening, and goes with the person’s next message', async () => {
    const { a, id } = await opening(true)
    await a.mgr.processes.restartSession(id)
    expect(info(a, id)).toMatchObject({ interruption: { reason: 'interrupted', undelivered: true } })
    expect(inInbox(info(a, id))).toBe(true)
    expect(interruptions(id)).toEqual([expect.objectContaining({ interruption: expect.objectContaining({ undelivered: true }) })])

    await a.mgr.inputs.send(id, 'and the docs', undefined, { fromPerson: true })
    expect(info(a, id).interruption).toBeNull()
  })

  const lost = async () => {
    const { a, id } = await opening(true)
    await a.mgr.processes.restartSession(id)
    return { a, id, h: a.claude.handles.get(id)! }
  }

  it.each<[string, (l: Awaited<ReturnType<typeof lost>>) => unknown]>([
    ['the mail of another session', ({ a, id }) => a.mgr.events.deliverMail(id, { text: 'how far are you?', line: '1 mail', by: 'agentMail' })],
    ['a script', ({ a, id }) => a.mgr.inputs.send(id, 'nightly check')],
    ['the tool itself', ({ id, h }) => h.emit({ type: 'state_change', sessionId: id, state: 'working' })],
  ])('stays through a turn started by %s (#3142)', async (_, starts) => {
    const l = await lost()
    const { interruption } = info(l.a, l.id)
    await starts(l)
    expect(info(l.a, l.id)).toMatchObject({ state: 'working', interruption })
    expect(inInbox(info(l.a, l.id))).toBe(false)
    l.h.answer('done')
    expect(info(l.a, l.id).interruption).toEqual(interruption)
    expect(inInbox(info(l.a, l.id))).toBe(true)
    expect(store.sessions.listSessions().find((s) => s.id === l.id)?.interruption).toEqual(interruption)
  })

  it('stays through a turn that retried past the bound and then ended normally (#3142)', async () => {
    const { a, id, h } = await lost()
    const { interruption } = info(a, id)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    h.emit({ type: 'state_change', sessionId: id, state: 'working' })
    h.emit({ type: 'activity', sessionId: id, activity: 'retrying' })
    vi.advanceTimersByTime(RECONNECTING_FLAG_MS + 1000)
    expect(info(a, id)).toMatchObject({ state: 'working', activity: 'retrying', interruption })
    h.answer('done')
    expect(info(a, id).interruption).toEqual(interruption)
    expect(inInbox(info(a, id))).toBe(true)
  })

  it('goes with the next turn once it was seen (#3142)', async () => {
    const { a, id, h } = await lost()
    a.mgr.sessionSettings.markRead(id, { seq: 0, at: info(a, id).interruption!.at })
    h.emit({ type: 'state_change', sessionId: id, state: 'working' })
    expect(info(a, id).interruption).toBeNull()
  })

  it('goes with a message the person sends into a turn another started, and every window hears it (#3142)', async () => {
    const { a, id, h } = await lost()
    h.emit({ type: 'state_change', sessionId: id, state: 'working' })
    await a.mgr.inputs.send(id, 'and the docs', undefined, { fromPerson: true })
    expect(info(a, id).interruption).toBeNull()
    expect(interruptions(id).at(-1)).toMatchObject({ interruption: null })
  })

  it('comes back when the message sent for it is lost as well (#3142)', async () => {
    const { a, id, h } = await lost()
    h.send = () => h.emit(undeliveredNotice(id, 1, 'were still queued when the session closed', ['and the docs'], true)!)
    await a.mgr.inputs.send(id, 'and the docs', undefined, { fromPerson: true })
    expect(interruptions(id).slice(-2)).toEqual([
      expect.objectContaining({ interruption: null }),
      expect.objectContaining({ interruption: expect.objectContaining({ undelivered: true }) }),
    ])
  })

  const crash = (sessionId: string): NormalizedEvent => ({ type: 'error', sessionId, error: { code: 'adapter_crashed', message: 'the tool crashed', retryable: false } })

  it.each([['at rest', false], ['in a turn another started', true]])('stays through a crash %s, which the session shows as well (#3142)', async (_, inTurn) => {
    const { a, id, h } = await lost()
    const { interruption } = info(a, id)
    if (inTurn) h.emit({ type: 'state_change', sessionId: id, state: 'working' })
    h.emit(crash(id))
    expect(info(a, id)).toMatchObject({ state: 'error', lastError: 'the tool crashed', interruption: { ...interruption, at: expect.any(Number) } })
    expect(inInbox(info(a, id))).toBe(true)
  })

  it.each([['at rest', false], ['that ended a turn', true]])('is a new stop after a crash %s, so a Done given before the crash does not hide it (#3142)', (_, endedTurn) => {
    const interruption: Interruption = { reason: 'interrupted', at: 1, undelivered: true }
    expect(interruptionAfter(crash('s1'), 1_000, endedTurn, { interruption })).toEqual({ ...interruption, at: 1_000 })
  })

  it('gives way to a crash once it was seen, so the crash is listed (#3142)', async () => {
    const { a, id, h } = await lost()
    h.emit({ type: 'state_change', sessionId: id, state: 'working' })
    a.mgr.sessionSettings.markRead(id, { seq: 0, at: info(a, id).interruption!.at })
    h.emit(crash(id))
    expect(info(a, id)).toMatchObject({ state: 'error', interruption: null })
    expect(inInbox(info(a, id))).toBe(true)
  })

  it('tells a window that shows the session working that it rests, when no new process says so', async () => {
    const { a, id } = await opening(true)
    a.claude.refuses = true
    await a.mgr.processes.restartSession(id).catch(() => {})
    expect(events.flatMap((e) => (e.type === 'state_change' && e.sessionId === id ? [e.state] : []))).toEqual([info(a, id).state])
    expect(inInbox(info(a, id))).toBe(true)
  })

  const failure = (sessionId: string, message: string): NormalizedEvent => ({ type: 'error', sessionId, error: { code: 'internal', message, retryable: true } })

  it.each([['at rest', false], ['in a turn another started', true]])('stays through an error %s, as a new stop, and gives way to it once seen (#3166)', async (_, inTurn) => {
    for (const seen of [false, true]) {
      const { a, id, h } = await lost()
      if (inTurn) h.emit({ type: 'state_change', sessionId: id, state: 'working' })
      const { at } = info(a, id).interruption!
      if (seen) a.mgr.sessionSettings.markRead(id, { seq: 0, at })
      vi.useFakeTimers({ toFake: ['Date'], now: at + 1_000 })
      h.emit(failure(id, 'the model refused the request'))
      vi.useRealTimers()
      expect(info(a, id)).toMatchObject({ state: 'error' })
      expect(info(a, id).interruption, `seen: ${seen}`).toEqual(seen ? null : { reason: 'interrupted', at: at + 1_000, undelivered: true })
    }
  })

  it.each<[Interruption['reason'], (id: string) => NormalizedEvent]>([
    ['limit', (sessionId) => ({ type: 'limit_reached', sessionId })],
    ['limit', (sessionId) => planLimit(sessionId, "You've hit your usage limit")],
    ['network', (sessionId) => failure(sessionId, ECONNREFUSED)],
    ['interrupted', (sessionId) => ({ type: 'state_change', sessionId, state: 'waiting_input', reason: INTERRUPTED_BY_TOOL })],
  ])('stays under a %s stop of a turn another started, and alone once the next turn begins (#3166)', async (reason, stops) => {
    const { a, id, h } = await lost()
    h.emit({ type: 'state_change', sessionId: id, state: 'working' })
    h.emit(stops(id))
    const { interruption } = info(a, id)
    expect(interruption).toMatchObject({ reason, undelivered: true })
    expect(inInbox(info(a, id))).toBe(true)
    await a.mgr.inputs.send(id, 'nightly check')
    const alone = { reason: 'interrupted', at: interruption!.at, undelivered: true }
    expect(info(a, id)).toMatchObject({ state: 'working' })
    expect(info(a, id).interruption).toEqual(alone)
    h.answer('done')
    expect(info(a, id).interruption).toEqual(alone)
    expect(inInbox(info(a, id))).toBe(true)
  })

  it('is not sent to the windows again by turns that leave it as it is (#3166)', async () => {
    const { a, id, h } = await lost()
    const { interruption } = info(a, id)
    events = []
    for (let turn = 0; turn < 2; turn++) {
      h.emit({ type: 'state_change', sessionId: id, state: 'working' })
      h.emit({ type: 'state_change', sessionId: id, state: 'working' })
      h.answer('done')
    }
    expect(info(a, id).interruption).toEqual(interruption)
    expect(interruptions(id)).toEqual([])
  })

  it('does not come with the stop that ends a turn it was seen in (#3166)', async () => {
    const { a, id, h } = await lost()
    h.emit({ type: 'state_change', sessionId: id, state: 'working' })
    a.mgr.sessionSettings.markRead(id, { seq: 0, at: info(a, id).interruption!.at })
    h.emit({ type: 'limit_reached', sessionId: id })
    expect(info(a, id).interruption).toEqual({ reason: 'limit', at: expect.any(Number) })
  })

  it.each<['quit' | 'shutdown']>([['quit'], ['shutdown']])('stays under a %s that cut a turn another started (#3166)', async (reason) => {
    const { a, id, h } = await lost()
    h.emit({ type: 'state_change', sessionId: id, state: 'working' })
    if (reason === 'shutdown') a.mgr.interruptions.markTurnLost(a.mgr.table.meta.get(id)!, false, 'shutdown')
    const b = reason === 'shutdown' ? a : host()
    expect(info(b, id).interruption).toMatchObject({ reason, undelivered: true })
  })

  it('leaves the Inbox once the session is opened', async () => {
    const { a, id } = await opening(true)
    await a.mgr.processes.restartSession(id)
    a.mgr.sessionSettings.markRead(id, { seq: info(a, id).lastSeq, at: info(a, id).interruption!.at })
    expect(inInbox(info(a, id))).toBe(false)
  })

  it('makes no line when it came from another sender', async () => {
    const { a, id } = await opening(false)
    await a.mgr.processes.restartSession(id)
    expect(events).toContainEqual(expect.objectContaining({ type: 'notice', text: expect.stringContaining('not delivered') }))
    expect(info(a, id).interruption ?? null).toBeNull()
  })

  it('makes no line when the person stopped it', async () => {
    const { a, id } = await opening(true)
    a.mgr.inputs.interrupt(id)
    await a.mgr.processes.restartSession(id)
    expect(info(a, id).interruption ?? null).toBeNull()
    expect(inInbox(info(a, id))).toBe(false)
  })

  it.each([['at rest', false], ['in a turn', true]])('is listed when a crash %s lost it, as one stop that every window hears before the error (#3166)', async (_, inTurn) => {
    const { a, id, h } = await opening(true)
    if (inTurn) h.emit({ type: 'state_change', sessionId: id, state: 'working' })
    h.ledger.exited(false, 'the tool crashed')
    const { interruption } = info(a, id)
    expect(info(a, id)).toMatchObject({ state: 'error', interruption: { reason: 'interrupted', undelivered: true } })
    expect(inInbox(info(a, id))).toBe(true)
    const said = events.flatMap((e, i) => (e.type === 'interruption' && e.sessionId === id ? [{ i, stop: e.interruption }] : []))
    expect(said.map((s) => s.stop)).toEqual(said.map(() => interruption))
    expect(said[0]!.i).toBeLessThan(events.findIndex((e) => e.type === 'error'))
  })

  it('is listed when the tool had taken it and crashed before it answered (#3166)', async () => {
    const { a, id, h } = await opening(true)
    const ledger = new MidTurnLedger(id, h.emit, {
      label: 'Tool',
      write: () => ({ answer: new Promise(() => {}) }),
      interrupt: async () => {},
      releaseCards() {},
      connectionEnded() {},
      close: async () => {},
    }, h.opts.inputs)
    h.dispose = () => ledger.dispose()
    h.send = (text, opts) => ledger.send(text, opts?.id)
    await a.mgr.inputs.send(id, 'and the docs', undefined, { fromPerson: true })
    await new Promise((r) => setImmediate(r))
    expect(ledger.waiting).toBe(1)
    ledger.exited(false, 'the tool crashed')
    expect(info(a, id)).toMatchObject({ state: 'error', interruption: { undelivered: true } })
  })

  const stoppable = (h: OpeningHandle) => {
    h.opts.inputs?.took(h.given)
    let exit = () => {}
    const exited = new Promise<void>((r) => (exit = r))
    let closes = 0
    const ledger = new MidTurnLedger(h.sessionId, h.emit, {
      label: 'Tool',
      write: () => ({ answer: new Promise(() => {}) }),
      interrupt: async () => {},
      releaseCards() {},
      connectionEnded() {},
      close: () => (closes++ === 0 ? exited : Promise.resolve()),
    }, h.opts.inputs)
    h.send = (text, opts) => ledger.send(text, opts?.id)
    h.dispose = () => ledger.dispose()
    return { exit, ledger }
  }
  const pick = async (a: ReturnType<typeof host>, id: string, tool: ToolName) => {
    const usable = vi.spyOn(a.mgr.toolRegistry, 'usable')
    const switching = a.mgr.processes.switchTool(id, tool)
    void switching.catch(() => {})
    await usable.mock.results.at(-1)!.value
    await new Promise((r) => setImmediate(r))
    return { switching }
  }

  const restart = (a: ReturnType<typeof host>, id: string) => a.mgr.processes.restartSession(id)
  const toCodex = async (a: ReturnType<typeof host>, id: string) => (await pick(a, id, 'codex')).switching
  it.each([
    ['is switched', [toCodex]],
    ['is switched while a restart closes it', [restart, toCodex]],
    ['is switched and a restart comes within the close', [toCodex, restart]],
  ])('comes back and stays listed when its tool %s (#3192)', async (_, steps) => {
    const { a, id, h } = await opening(true)
    const { exit, ledger } = stoppable(h)
    await a.mgr.inputs.send(id, 'and the docs', undefined, { fromPerson: true })
    await new Promise((r) => setImmediate(r))
    expect(ledger.waiting).toBe(1)

    const done: Promise<unknown>[] = []
    for (const step of steps) {
      done.push(step(a, id))
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
    }
    exit()
    await Promise.all(done)

    expect(events.flatMap((e) => (e.type === 'notice' && e.undelivered ? e.undelivered : []))).toEqual(['and the docs'])
    expect(info(a, id)).toMatchObject({ tool: 'codex', interruption: { reason: 'interrupted', undelivered: true } })
    expect(inInbox(info(a, id))).toBe(true)
    expect(store.sessions.listSessions().find((s) => s.id === id)?.interruption).toEqual(info(a, id).interruption)
  })

  it('goes to the new tool when it is sent while the old one still closes (#3192)', async () => {
    const { a, id, h } = await opening(true)
    const { exit } = stoppable(h)
    const { switching } = await pick(a, id, 'codex')
    const sent = a.mgr.inputs.send(id, 'and the tests', undefined, { fromPerson: true })
    await new Promise((r) => setImmediate(r))
    exit()
    await Promise.all([switching, sent])
    expect(a.codex.handles.get(id)?.sent).toEqual([expect.stringContaining('and the tests')])
    expect(events.filter((e) => e.type === 'notice' && e.undelivered)).toEqual([])
  })

  it('of two tools picked within the close the last one stays (#3192)', async () => {
    const { a, id, h } = await opening(true)
    const { exit } = stoppable(h)
    const first = await pick(a, id, 'codex')
    const last = await pick(a, id, 'grok')
    exit()
    await Promise.all([first.switching, last.switching])
    expect(info(a, id).tool).toBe('grok')
    expect(events.filter((e) => e.type === 'state_change' && e.reason === 'tool_changed')).toHaveLength(1)
  })

  it('the tool a session has, picked again while a switch closes it, stays with its conversation (#3192)', async () => {
    const { a, id, h } = await opening(true)
    const { externalId } = info(a, id)
    a.claude.capabilities.exclusiveWriter = true
    const { exit } = stoppable(h)
    const { switching } = await pick(a, id, 'codex')
    const back = a.mgr.processes.switchTool(id, 'claude')
    exit()
    expect(await switching).toMatchObject({ tool: 'claude' })
    expect(await back).toMatchObject({ tool: 'claude', externalId, live: false })
    expect(info(a, id)).toMatchObject({ tool: 'claude', externalId })
    expect(store.settings.appSetting(`external_synced:${id}`)).toMatch(/^\d+$/)
  })

  it.each<[string, ToolName[]]>([
    ['the same tool picked again', ['codex', 'codex']],
    ['another tool picked before it', ['grok', 'codex']],
  ])('a tool that runs is not closed by %s, whose check ends late (#3192)', async (_, [slow, quick]) => {
    const { a, id } = await opening(true)
    let found = () => {}
    const checked = new Promise<void>((r) => (found = r))
    const late = () => {
      vi.spyOn(a.mgr.toolRegistry, 'usable').mockImplementationOnce(async (adapter) => {
        await checked
        return adapter.detect()
      })
      return a.mgr.processes.switchTool(id, slow!)
    }
    const before = slow === quick ? null : late()
    const picked = a.mgr.processes.switchTool(id, quick!)
    const overtaken = before ?? late()
    await picked
    await a.mgr.inputs.send(id, 'and the tests', undefined, { fromPerson: true })
    const { externalId } = info(a, id)
    found()
    expect(await overtaken).toMatchObject({ tool: quick, live: true, externalId })
  })

  it('a tool whose close fails is switched all the same (#3192)', async () => {
    const { a, id, h } = await opening(true)
    h.dispose = () => Promise.reject(new Error('the tool did not close'))
    expect(await a.mgr.processes.switchTool(id, 'codex')).toMatchObject({ tool: 'codex', live: false })
  })

  it('a session deleted while a tool switch closes it does not come back (#3192)', async () => {
    const { a, id, h } = await opening(true)
    const { exit } = stoppable(h)
    const { switching } = await pick(a, id, 'codex')
    const deleting = a.mgr.archive.trash.trashSession(id)
    exit()
    await expect(switching).rejects.toMatchObject({ code: 'session_not_found' })
    await deleting
    expect(store.sessions.listSessions().map((s) => s.id)).not.toContain(id)
  })

  it('a session deleted while the tool picked for it is checked stays gone, and nothing more is said of it (#3198)', async () => {
    const { a, id } = await opening(true)
    let found = () => {}
    const checked = new Promise<void>((r) => (found = r))
    const detect = a.codex.detect.bind(a.codex)
    a.codex.detect = async () => {
      await checked
      return detect()
    }
    const switching = expect(a.mgr.processes.switchTool(id, 'codex')).rejects.toMatchObject({ code: 'session_not_found' })
    await a.mgr.archive.trash.trashSession(id)
    events = []
    found()
    await switching
    expect(events).toEqual([])
    expect(store.sessions.listSessions().map((s) => s.id)).not.toContain(id)
  })

  const archive = (a: ReturnType<typeof host>, id: string) => a.mgr.archive.trash.trashSession(id)
  it.each([
    ['alone', [archive]],
    ['while a restart closes its tool', [restart, archive]],
    ['while a tool switch closes it', [toCodex, archive]],
    ['and a restart comes within the close', [archive, restart]],
  ])('is in the session archive as not delivered when the session is archived %s (#3198)', async (_, steps) => {
    const { a, id, h } = await opening(true)
    const { exit, ledger } = stoppable(h)
    await a.mgr.inputs.send(id, 'and the docs', undefined, { fromPerson: true })
    await new Promise((r) => setImmediate(r))
    expect(ledger.waiting).toBe(1)

    const done: Promise<unknown>[] = []
    for (const step of steps) {
      done.push(step(a, id))
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
    }
    exit()
    await Promise.allSettled(done)

    expect(store.trash.isTrashed(id)).toBe(true)
    expect(a.mgr.processes.running.has(id)).toBe(false)
    const kept = await a.mgr.archive.trash.readTrashed(id, 50)
    expect(kept.map((m) => m.payload).filter((p) => JSON.stringify(p).includes('undelivered'))).toEqual([{ text: 'and the docs', byPerson: true, inputId: expect.any(String), undelivered: true }, expect.objectContaining({ type: 'notice', undelivered: ['and the docs'] })])
  })

  it('a session is archived although the close it waited for failed (#3198)', async () => {
    const { a, id, h } = await opening(true)
    const { exit } = stoppable(h)
    const failing = vi.spyOn(a.mgr.record, 'closeStream').mockImplementationOnce(() => {
      throw new Error('the store is busy')
    })
    const restarting = expect(restart(a, id)).rejects.toThrow('the store is busy')
    const archiving = archive(a, id)
    exit()
    await Promise.all([restarting, archiving])
    expect(failing).toHaveBeenCalled()
    expect(store.trash.isTrashed(id)).toBe(true)
  })

  it.each([
    ['a restart closes its tool', restart],
    ['it goes to sleep', (a: ReturnType<typeof host>, id: string) => a.mgr.processes.sleepSession(id)],
  ])('a session deleted while %s starts no tool again, not for a message that waits for the close either (#3198)', async (_, close) => {
    const { a, id, h } = await opening(true)
    h.answer('done')
    const { exit } = stoppable(h)
    const started = vi.spyOn(a.claude, 'createSession')
    const closing = close(a, id)
    expect(a.mgr.processes.processesClosing.has(id)).toBe(true)
    const sent = a.mgr.inputs.send(id, 'and the tests', undefined, { fromPerson: true })
    await new Promise((r) => setImmediate(r))
    const deleting = archive(a, id)
    await new Promise((r) => setImmediate(r))
    exit()
    await Promise.allSettled([closing, sent, deleting])
    expect(store.trash.isTrashed(id)).toBe(true)
    expect(started).not.toHaveBeenCalled()
    expect(a.mgr.processes.resuming.size).toBe(0)
  })

  it('a tool picked earlier whose check ends later does not replace the one picked after it, and answers with that one (#3192)', async () => {
    const { a, id, h } = await opening(true)
    const { exit } = stoppable(h)
    let found = () => {}
    const checked = new Promise<void>((r) => (found = r))
    const detect = a.codex.detect.bind(a.codex)
    a.codex.detect = async () => {
      await checked
      return detect()
    }
    const first = a.mgr.processes.switchTool(id, 'codex')
    const last = await pick(a, id, 'grok')
    found()
    await new Promise((r) => setImmediate(r))
    exit()
    expect(await first).toMatchObject({ tool: 'grok' })
    await last.switching
    expect(info(a, id).tool).toBe('grok')
  })

  it('comes back when two tools are picked at once (#3192)', async () => {
    const { a, id, h } = await opening(true)
    const { exit } = stoppable(h)
    const dispose = vi.spyOn(h, 'dispose')
    await a.mgr.inputs.send(id, 'and the docs', undefined, { fromPerson: true })
    await new Promise((r) => setImmediate(r))
    const first = a.mgr.processes.switchTool(id, 'codex')
    const last = await pick(a, id, 'grok')
    exit()
    await Promise.all([first, last.switching])
    expect(info(a, id)).toMatchObject({ tool: 'grok', interruption: { undelivered: true } })
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  const loss: Interruption = { reason: 'interrupted', at: 5, undelivered: true }
  it.each<[string, Interruption, Interruption | null]>([
    ['keeps a loss as it is', loss, loss],
    ['keeps only the loss of a stop that carries one', { reason: 'limit', at: 5, resetAt: 9, undelivered: true }, loss],
    ['takes a loss that was seen', { ...loss, seen: true }, null],
    ['takes a stop without a loss', { reason: 'limit', at: 5 }, null],
  ])('a tool switch %s, and tells the windows only a change (#3192)', async (_, before, after) => {
    const { a, id } = await lost()
    a.mgr.table.writeSession(a.mgr.table.sessionOf(id), { interruption: before })
    events = []
    expect((await a.mgr.processes.switchTool(id, 'codex')).interruption).toEqual(after)
    expect(info(a, id).interruption).toEqual(after)
    expect(interruptions(id).map((e) => e.type === 'interruption' && e.interruption)).toEqual(before === after ? [] : [after])
  })

  it('joins the stop that stands, unseen and at its own time, and a reconnecting mark gives way to it (#3166)', () => {
    const closed = undeliveredNotice('s1', 1, 'were still queued when the session closed', ['and the docs'], true)!
    const waiting: Interruption = { reason: 'limit', at: 1, resetAt: 5_000, autoContinue: { at: 5_000, tries: 0 } }
    const over = (interruption: Interruption | null) => interruptionAfter(closed, 1_000, false, { interruption })
    expect(over({ ...waiting, seen: true })).toEqual({ ...waiting, at: 1_000, undelivered: true })
    for (const i of [null, { reason: 'reconnecting' as const, at: 1 }]) expect(over(i)).toEqual({ reason: 'interrupted', at: 1_000, undelivered: true })
  })

  it('outlives a restart in a turn that was reconnecting', async () => {
    const { a, id, h } = await lost()
    h.emit({ type: 'state_change', sessionId: id, state: 'working' })
    a.mgr.table.writeSession(a.mgr.table.sessionOf(id), { interruption: { reason: 'reconnecting', at: 5, undelivered: true } })
    await a.mgr.processes.restartSession(id)
    expect(events).toContainEqual(expect.objectContaining({ type: 'state_change', sessionId: id, reason: 'process_closed' }))
    expect(info(a, id).interruption).toMatchObject({ reason: 'interrupted', undelivered: true })
  })

  it('does not come back with the stop it stood with, once both were seen (#3166)', () => {
    const interruption: Interruption = { reason: 'network', at: 1, undelivered: true, seen: true }
    expect(interruptionAfter(failure('s1', 'the model refused the request'), 1_000, false, { interruption })).toEqual({ reason: 'network', at: 1_000 })
  })

  it('leaves the reset and the error of a limit it joined as they are (#3166)', () => {
    const stop: Interruption = { reason: 'limit', at: 1, resetAt: 5_000, undelivered: true }
    const session = { interruption: stop }
    expect(interruptionAfter(planLimit('s1', "You've hit your usage limit"), 1_000, false, session)).toBeUndefined()
    expect(interruptionAfter({ type: 'limit_reached', sessionId: 's1', resumeAt: new Date(9_000).toISOString() }, 1_000, false, session)).toEqual({ ...stop, resetAt: 9_000 })
    expect(interruptionAfter(failure('s1', 'the model refused the request'), 1_000, false, session)).toEqual({ ...stop, at: 1_000 })
  })
})

describe('a turn a quit stopped (#698)', () => {
  it('a start that resets a session mid-turn to idle leaves a line in its conversation and marks it quit', async () => {
    const a = host()
    const project = await trustedProject(a.mgr, root)
    const s = await a.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude' })
    await a.mgr.inputs.send(s.id, 'a long job')
    expect(store.sessions.listSessions().find((x) => x.id === s.id)?.state).toBe('working')

    const b = host()
    expect(info(b, s.id)).toMatchObject({ state: 'idle', interruption: { reason: 'quit' } })
    const last = store.messages.loadMessages(s.id, 5).at(-1)!
    expect(last.payload).toMatchObject({ type: 'notice', level: 'warning', from: 'Centralu' })
    expect(last.payload).toMatchObject({ text: 'Centralu quit or restarted while this turn was running, so it stopped before it finished.' })
    expect(info(b, s.id).lastSeq).toBe(last.seq)
  })

  it('a session started from another computer is marked in the list and the store alike, and keeps its mark (#3191)', async () => {
    const a = host()
    const project = await trustedProject(a.mgr, root)
    const s = await a.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude', fromHub: {} })
    await a.mgr.inputs.send(s.id, 'a long job')

    const b = host()
    const { interruption, lastSeq } = store.sessions.listSessions().find((x) => x.id === s.id)!
    expect(interruption).toMatchObject({ reason: 'quit' })
    expect(info(b, s.id)).toMatchObject({ state: 'idle', interruption, lastSeq, startedFromHub: true })
  })

  it('a session at rest is left alone by the next start', async () => {
    const a = host()
    const project = await trustedProject(a.mgr, root)
    const s = await a.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude' })
    await a.mgr.inputs.send(s.id, 'short')
    a.claude.handles.get(s.id)!.answer('done')
    const before = store.messages.loadMessages(s.id, 10).length
    const b = host()
    expect(info(b, s.id)).toMatchObject({ state: 'waiting_input', interruption: null })
    expect(store.messages.loadMessages(s.id, 10)).toHaveLength(before)
  })

  it('a requester the same quit cut is not woken at launch: its own Continue covers its children', async () => {
    const a = host()
    wireHostMail(a.mgr, store)
    const { parent, child } = await parentAndChild(a)
    await a.mgr.inputs.send(parent, 'keep going while the child works')
    const b = host()
    wireHostMail(b.mgr, store).afterReady()
    await startNoticesRan()
    expect(noticesTo(parent)).toEqual([])
    expect(b.claude.handles.has(parent)).toBe(false)
    expect(info(b, parent)).toMatchObject({ state: 'idle', interruption: { reason: 'quit' } })
    expect(info(b, child).interruption).toMatchObject({ reason: 'quit' })
  })

  it("the list of sessions a session's tools read says which children stopped and why", async () => {
    const a = host()
    wireHostMail(a.mgr, store)
    const { parent, child } = await parentAndChild(a)
    const b = host()
    expect(info(b, child).interruption).toMatchObject({ reason: 'quit' })
    const row = (await b.mgr.sessionReads(parent).listSessions()).find((r) => r.sessionId === child)
    expect(row?.interruption).toMatchObject({ reason: 'quit' })
  })
})

describe("the person's own turn a quit cut (#1946)", () => {
  it('is told to nobody: not to the session that started this one', async () => {
    const a = host()
    wireHostMail(a.mgr, store)
    const { parent, child } = await parentAndChild(a)
    a.claude.handles.get(child)!.answer('indent fixed')
    await eventually(() => info(a, child).state !== 'working')
    await a.mgr.inputs.send(child, 'now tidy the imports')
    expect(info(a, child).state).toBe('working')
    const b = host()
    wireHostMail(b.mgr, store).afterReady()
    await startNoticesRan()
    expect(info(b, child).interruption).toMatchObject({ reason: 'quit' })
    expect(noticesTo(parent)).toEqual([])
  })
})

describe("a turn a linked hub's update cut (#1618)", () => {
  const sentTo = (h: ReturnType<typeof host>, id: string) => h.claude.handles.get(id)?.sent ?? []
  const lines = (id: string) => store.messages.loadMessages(id, 50).map((m) => JSON.stringify(m.payload))
  const folder = memoryUpdateFolder
  const stopForUpdate = async (h: ReturnType<typeof host>) => {
    h.mgr.tenure.stopForUpdate()
    await h.mgr.tenure.disposeAll()
  }

  it("is listed by the stop, continued once with Centralu's note; its parent hears nothing, and the continued turn's end says so (#1966)", async () => {
    const f = folder()
    const a = host({ updateResume: f })
    wireHostMail(a.mgr, store)
    const { parent, child } = await parentAndChild(a)
    expect(info(a, child).state).toBe('working')
    await stopForUpdate(a)
    const listedAt = store.messages.nextSeq(child) - 1
    expect(f.turns()).toEqual([{ id: child, seq: listedAt }])

    const b = host({ updateResume: f })
    wireHostMail(b.mgr, store)
    expect(info(b, child)).toMatchObject({ state: 'working' })
    expect(info(b, child).interruption ?? null).toBeNull()
    expect(sentTo(b, child)).toHaveLength(0)
    expect(b.mgr.tenure.updateContinued().map((c) => c.sessionId)).toEqual([child])
    await eventually(() => sentTo(b, child).length === 1)
    expect(sentTo(b, child)[0]).toContain('Centralu on this machine was updated while your turn was running')
    expect(sentTo(b, child)[0]).toContain('Continue where you stopped. Check what already happened before repeating a step.')
    await eventually(() => f.ids() === null)
    expect(store.messages.nextSeq(child) - 1).toBeGreaterThan(listedAt)
    expect(b.mgr.tenure.updateContinued().map((c) => c.sessionId)).toEqual([child])
    expect(store.messages.loadMessages(child, 50).filter((m) => m.role === 'user')).toEqual([])
    expect(lines(child).some((l) => l.includes('Centralu was updated during this turn, which stopped it; Centralu continued it'))).toBe(true)
    expect(lines(child).some((l) => l.includes('Centralu quit or restarted while this turn was running'))).toBe(false)

    await startNoticesRan()
    expect(noticesTo(parent)).toEqual([])

    b.claude.handles.get(child)!.answer('Sidebar indent fixed.')
    await eventually(() => cutEnds(child).length === 1)
    await b.mgr.inputs.send(child, 'and the header')
    b.claude.handles.get(child)!.answer('Header fixed.')
    await startNoticesRan()
    expect(cutEnds(child)).toHaveLength(1)
    expect(noticesTo(parent)).toEqual([])
    expect(sentTo(b, child)).toHaveLength(2)
  })

  it("goes on as well when the person's mail comes in while the host stops: that line is written as the mail is given, the line of one before the stop at once (#3361)", async () => {
    const f = folder()
    const a = host({ updateResume: f })
    const mail = wireHostMail(a.mgr, store)
    const { child } = await parentAndChild(a)
    const reply = (text: string) => mail.mailbox.send(PERSON, { to: addressOf(child), text, needsReply: false })
    const before = reply('also the footer')
    expect(lines(child).filter((l) => l.includes(before.id))).toHaveLength(1)
    mail.delivery.stop()
    await stopForUpdate(a)
    const sent = reply('also the header')

    const b = host({ updateResume: f })
    wireHostMail(b.mgr, store)
    expect(b.mgr.tenure.updateContinued().map((c) => c.sessionId)).toEqual([child])
    await eventually(() => sentTo(b, child).some((text) => text.includes(sent.id)))
    await eventually(() => lines(child).filter((l) => l.includes(sent.id)).length === 1)
    expect(lines(child).filter((l) => l.includes(before.id))).toHaveLength(1)
  })

  it('a host stopped again before the Continue went in leaves the turn listed, and the one after it continues it once (#1618 review D2)', async () => {
    const f = folder()
    const a = host({ updateResume: f })
    wireHostMail(a.mgr, store)
    const { child } = await parentAndChild(a)
    await stopForUpdate(a)
    const b = host({ updateResume: f })
    await stopForUpdate(b)
    expect(sentTo(b, child)).toHaveLength(0)
    expect(f.ids()).toEqual([child])
    const c = host({ updateResume: f })
    await eventually(() => sentTo(c, child).length === 1)
    await eventually(() => f.ids() === null)
    c.claude.handles.get(child)!.answer('done')
    await c.mgr.tenure.disposeAll()
    const d = host({ updateResume: f })
    await startNoticesRan()
    await new Promise((r) => setTimeout(r, 50))
    expect(d.claude.handles.has(child)).toBe(false)
  })

  it('a list left behind (a file held open when it was to go) continues no later turn there (#1626 review)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const f = folder()
    const a = host({ updateResume: f })
    wireHostMail(a.mgr, store)
    const { child } = await parentAndChild(a)
    await stopForUpdate(a)
    const remove = f.remove
    f.remove = () => {
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
    }
    const b = host({ updateResume: f })
    await eventually(() => sentTo(b, child).length === 1)
    expect(f.ids()).toEqual([])
    b.claude.handles.get(child)!.answer('Sidebar indent fixed.')
    await eventually(() => info(b, child).state !== 'working')
    await b.mgr.inputs.send(child, 'now the header')
    await b.mgr.tenure.disposeAll()
    f.remove = remove
    const c = host({ updateResume: f })
    expect(info(c, child)).toMatchObject({ state: 'idle', interruption: { reason: 'quit' } })
    await startNoticesRan()
    await new Promise((r) => setTimeout(r, 50))
    expect(c.claude.handles.has(child)).toBe(false)
    expect(lines(child).filter((l) => l.includes('Centralu continued it'))).toHaveLength(1)
    expect(f.ids()).toBeNull()
  })

  it.runIf(HOST_FAMILY === 'windows')('a list a virus scanner holds for a moment when the next host starts is read again, and its turn is continued (#1626 review)', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const f = folder()
    const a = host({ updateResume: f })
    wireHostMail(a.mgr, store)
    const { child } = await parentAndChild(a)
    await stopForUpdate(a)
    const read = f.read
    let held = 2
    f.read = (name) => {
      if (held-- > 0) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      return read(name)
    }
    const b = host({ updateResume: f })
    expect(info(b, child)).toMatchObject({ state: 'working' })
    await eventually(() => sentTo(b, child).length === 1)
    expect(said.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('EBUSY') && l.includes('reading it again'))).toHaveLength(2)
    await eventually(() => f.ids() === null)
  })

  it('a list a host from before #1618 never read (a rollback) continues no turn that host or a later stop began (#1626 review)', async () => {
    const f = folder()
    const a = host({ updateResume: f })
    wireHostMail(a.mgr, store)
    const { child } = await parentAndChild(a)
    await stopForUpdate(a)
    const old = host()
    expect(info(old, child)).toMatchObject({ state: 'idle', interruption: { reason: 'quit' } })
    await old.mgr.inputs.send(child, 'Continue')
    await old.mgr.tenure.disposeAll()
    const b = host({ updateResume: f })
    expect(info(b, child)).toMatchObject({ state: 'idle', interruption: { reason: 'quit' } })
    await startNoticesRan()
    await new Promise((r) => setTimeout(r, 50))
    expect(b.claude.handles.has(child)).toBe(false)
    expect(f.ids()).toBeNull()
  })

  it('a list that cannot be written is said with the error, and those turns end as a quit\'s do', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const f = folder()
    f.add = () => {
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
    }
    const a = host({ updateResume: f })
    wireHostMail(a.mgr, store)
    const { parent, child } = await parentAndChild(a)
    await stopForUpdate(a)
    expect(said.mock.calls.map((c) => String(c[0])).some((l) => l.includes('could not be listed') && l.includes('EPERM: operation not permitted'))).toBe(true)
    const b = host({ updateResume: f })
    expect(info(b, child)).toMatchObject({ state: 'idle', interruption: { reason: 'quit' } })
    wireHostMail(b.mgr, store).afterReady()
    await startNoticesRan()
    expect(taskTo(parent, child).row.settled).toBeNull()
    expect(noticesTo(parent)).toEqual([])
    expect(b.claude.handles.has(child)).toBe(false)
  })

  it('a Continue the tool takes while a second update stops the host is left to the next host, which continues it once (#1626 review)', async () => {
    const f = folder()
    const a = host({ updateResume: f })
    wireHostMail(a.mgr, store)
    const { parent, child } = await parentAndChild(a)
    await stopForUpdate(a)
    const b = host({ updateResume: f })
    wireHostMail(b.mgr, store)
    let accept: (() => void) | undefined
    const create = b.claude.createSession.bind(b.claude)
    b.claude.createSession = async (opts, emit) => {
      const h = await create(opts, emit)
      if (opts.sessionId !== child) return h
      return Object.assign(h, {
        sendTracked: (text: string, observer?: { accepted?: () => void }) => {
          h.send(text)
          return new Promise<void>((r) => {
            accept = () => {
              observer?.accepted?.()
              r()
            }
          })
        },
      })
    }
    await eventually(() => accept !== undefined)
    const stopping = stopForUpdate(b)
    accept!()
    await stopping
    expect(taskTo(parent, child).row.settled).toBeNull()
    expect(f.files.size).toBe(2)
    expect(f.ids()).toEqual([child])
    const c = host({ updateResume: f })
    wireHostMail(c.mgr, store)
    await eventually(() => sentTo(c, child).length === 1)
    await eventually(() => f.ids() === null)
    c.claude.handles.get(child)!.answer('done')
    await eventually(() => cutEnds(child).length === 1)
    expect(noticesTo(parent)).toEqual([])
    expect(lines(child).filter((l) => l.includes('Centralu continued it'))).toHaveLength(1)
  })

  it("a Continue the tool takes as the person quits is recorded by its line, so the list left standing names no turn that quit cut (#1626 review)", async () => {
    const f = folder()
    const a = host({ updateResume: f })
    wireHostMail(a.mgr, store)
    const { child } = await parentAndChild(a)
    await stopForUpdate(a)
    const b = host({ updateResume: f })
    let accept: (() => void) | undefined
    const create = b.claude.createSession.bind(b.claude)
    b.claude.createSession = async (opts, emit) => {
      const h = await create(opts, emit)
      if (opts.sessionId !== child) return h
      return Object.assign(h, {
        sendTracked: (text: string, observer?: { accepted?: () => void }) => {
          h.send(text)
          return new Promise<void>((r) => {
            accept = () => {
              observer?.accepted?.()
              r()
            }
          })
        },
      })
    }
    await eventually(() => accept !== undefined)
    const stopping = b.mgr.tenure.disposeAll()
    accept!()
    await stopping
    expect(lines(child).filter((l) => l.includes('Centralu continued it'))).toHaveLength(1)
    const c = host({ updateResume: f })
    expect(info(c, child)).toMatchObject({ state: 'idle', interruption: { reason: 'quit' } })
    await startNoticesRan()
    await new Promise((r) => setTimeout(r, 50))
    expect(c.claude.handles.has(child)).toBe(false)
    expect(f.ids()).toBeNull()
  })

  it('a host that starts to leave while the session wakes sends it no note, and the next host sends the one (#1626 review)', async () => {
    const f = folder()
    const a = host({ updateResume: f })
    wireHostMail(a.mgr, store)
    const { child } = await parentAndChild(a)
    await stopForUpdate(a)
    const b = host({ updateResume: f })
    let release: (() => void) | undefined
    const create = b.claude.createSession.bind(b.claude)
    b.claude.createSession = async (opts, emit) => {
      if (opts.sessionId === child) await new Promise<void>((r) => (release = r))
      return create(opts, emit)
    }
    await eventually(() => release !== undefined)
    const stopping = stopForUpdate(b)
    release!()
    await stopping
    expect(sentTo(b, child)).toHaveLength(0)
    expect(lines(child).filter((l) => l.includes('Centralu continued it'))).toHaveLength(0)
    const c = host({ updateResume: f })
    await eventually(() => sentTo(c, child).length === 1)
    await eventually(() => lines(child).filter((l) => l.includes('Centralu continued it')).length === 1)
  })

  it('lists only what is in a turn when the host stops: not a session the person stopped, nor one at rest; a stop not for an update lists nothing', async () => {
    const f = folder()
    const a = host({ updateResume: f })
    const project = await trustedProject(a.mgr, root)
    const open = async () => (await a.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude' })).id
    const [cut, stopped, rest] = [await open(), await open(), await open()]
    for (const id of [cut, stopped]) await a.mgr.inputs.send(id, 'a long job')
    a.claude.handles.get(stopped)!.emit({ type: 'state_change', sessionId: stopped, state: 'waiting_input', reason: 'interrupted' })
    await stopForUpdate(a)
    expect(f.ids()).toEqual([cut])
    const b = host({ updateResume: f })
    await eventually(() => sentTo(b, cut).length === 1)
    await startNoticesRan()
    expect(b.claude.handles.has(stopped)).toBe(false)
    expect(b.claude.handles.has(rest)).toBe(false)
    expect(info(b, stopped)).toMatchObject({ state: 'waiting_input' })
    expect(lines(stopped).some((l) => l.includes('Centralu continued it'))).toBe(false)

    await b.mgr.tenure.disposeAll()
    expect(f.ids()).toBeNull()
    const c = host({ updateResume: f })
    expect(info(c, cut)).toMatchObject({ state: 'idle', interruption: { reason: 'quit' } })
  })

  it('goes on after an update only where a turn waited for the card, and a quit marks only that one (#3328)', async () => {
    const f = folder()
    const a = host({ updateResume: f })
    const project = await trustedProject(a.mgr, root)
    const open = async () => (await a.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude' })).id
    const [rest, turn, theToolsOwn] = [await open(), await open(), await open()]
    for (const id of [rest, turn, theToolsOwn]) await a.mgr.inputs.send(id, 'a job')
    for (const id of [rest, theToolsOwn]) a.claude.handles.get(id)!.answer('done')
    for (const id of [rest, turn]) void a.mgr.cards.hostCards.askHost(id, { kind: 'other', raw: 'May I?' })
    a.claude.handles.get(theToolsOwn)!.emit({ type: 'approval_request', sessionId: theToolsOwn, requestId: 'r1', detail: { kind: 'command', command: 'ls', cwd: root } })
    for (const id of [rest, turn, theToolsOwn]) expect(info(a, id).pendingApproval).not.toBeNull()

    const killed = host()
    for (const id of [rest, theToolsOwn]) expect(info(killed, id)).toMatchObject({ state: 'waiting_input', interruption: null })
    expect(info(killed, turn)).toMatchObject({ state: 'idle', interruption: { reason: 'quit' } })
    store.sessions.upsertSession(info(a, turn))

    await stopForUpdate(a)
    expect(f.turns()!.map((t) => t.id)).toEqual([turn])
    const b = host({ updateResume: f })
    await eventually(() => [rest, turn, theToolsOwn].every((id) => sentTo(b, id).length === 1))
    expect(sentTo(b, turn)[0]).toContain('was updated while your turn was running')
    for (const id of [rest, theToolsOwn]) expect(sentTo(b, id)[0]).toContain('was updated. Your turn had ended')
  })

  it('a continued turn that ends at once carries the cut line on that turn, not on a later one', async () => {
    const f = folder()
    const a = host({ updateResume: f })
    wireHostMail(a.mgr, store)
    const { child } = await parentAndChild(a)
    await stopForUpdate(a)
    const b = host({ updateResume: f })
    wireHostMail(b.mgr, store)
    const create = b.claude.createSession.bind(b.claude)
    b.claude.createSession = async (opts, emit) => {
      const h = await create(opts, emit)
      const send = h.send.bind(h)
      h.send = (text: string) => {
        send(text)
        h.answer('done at once')
      }
      return h
    }
    await eventually(() => cutEnds(child).length === 1)
    const held = (b.mgr as unknown as { children: { children: { continuedCuts: Set<string> } } }).children.children.continuedCuts
    expect(held.has(child)).toBe(false)
  })

  it('a wake before the Continue went in (a window that sees the machine back) keeps the turn, and the Continue goes in once (#1618 review D4)', async () => {
    const f = folder()
    const a = host({ updateResume: f })
    wireHostMail(a.mgr, store)
    const { child } = await parentAndChild(a)
    await stopForUpdate(a)
    const from = events.length
    const b = host({ updateResume: f })
    wireHostMail(b.mgr, store)
    const woken = b.mgr.processes.resumeSession(child)
    await eventually(() => sentTo(b, child).length === 1)
    expect((await woken).resumed).toBe(true)
    await startNoticesRan()
    await new Promise((r) => setTimeout(r, 50))
    expect(sentTo(b, child)).toHaveLength(1)
    const states = events.slice(from).flatMap((e) => (e.type === 'state_change' && e.sessionId === child ? [e.state] : []))
    expect(states.every((s) => s === 'working')).toBe(true)
    b.claude.handles.get(child)!.answer('done')
    await eventually(() => cutEnds(child).length === 1)
  })

  it("one that cannot be continued ends as a quit's does, marked stopped, and leaves the list; its parent is told that it cannot start, and why (#3649)", async () => {
    const f = folder()
    const a = host({ updateResume: f })
    wireHostMail(a.mgr, store)
    const { parent, child } = await parentAndChild(a)
    await stopForUpdate(a)
    const listedAt = store.messages.nextSeq(child) - 1
    const b = host({ updateResume: f })
    wireHostMail(b.mgr, store)
    expect(info(b, child)).toMatchObject({ state: 'working' })
    const create = b.claude.createSession.bind(b.claude)
    b.claude.createSession = async (opts, emit) => {
      if (opts.sessionId === child) throw new Error('its conversation is gone there')
      return create(opts, emit)
    }
    await eventually(() => info(b, child).state === 'idle')
    expect(info(b, child).interruption).toMatchObject({ reason: 'quit' })
    expect(taskTo(parent, child).row.settled).toBeNull()
    expect(noticesTo(parent).map((n) => n.body)).toEqual([expect.stringMatching(/ cannot start, so your .* is not answered\. The reason: "its conversation is gone there"\. It still owes you the reply/)])
    expect(f.ids()).toBeNull()
    expect(store.messages.nextSeq(child) - 1).toBeGreaterThan(listedAt)
    expect(b.mgr.tenure.updateContinued()).toEqual([])
  })
})

describe("what an update's stop ends besides a turn (#1902)", () => {
  const sentTo = (h: ReturnType<typeof host>, id: string) => h.claude.handles.get(id)?.sent ?? []
  const lines = (id: string) => store.messages.loadMessages(id, 50).map((m) => JSON.stringify(m.payload))
  const stopForUpdate = async (h: ReturnType<typeof host>) => {
    h.mgr.tenure.stopForUpdate()
    await h.mgr.tenure.disposeAll()
  }
  async function withDevServer(h: ReturnType<typeof host>) {
    const project = await trustedProject(h.mgr, root)
    const id = (await h.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude' })).id
    await h.mgr.inputs.send(id, 'start the dev server')
    const handle = h.claude.handles.get(id)!
    handle.emit({ type: 'tool_call', sessionId: id, callId: 'call-1', summary: { tool: 'Bash', title: 'npm run dev', paths: [] }, input: { command: 'npm run dev -- --port 4000', run_in_background: true } })
    handle.emit({ type: 'background_tasks', sessionId: id, live: [{ id: 't1', kind: 'shell', description: 'Dev server', parentCallId: 'call-1', status: 'running' }] })
    handle.answer('started')
    return { id, handle }
  }

  it('a session whose turn had ended is told which background task the update stopped, with its command, and only once', async () => {
    const f = memoryUpdateFolder()
    const a = host({ updateResume: f })
    const { id } = await withDevServer(a)
    expect(info(a, id)).toMatchObject({ state: 'waiting_input' })
    await stopForUpdate(a)
    expect(f.turns()).toEqual([])
    expect(f.ids()).toEqual([id])

    const b = host({ updateResume: f })
    await eventually(() => sentTo(b, id).length === 1)
    const note = sentTo(b, id)[0]!
    expect(note).toContain('Centralu on this machine was updated. Your turn had ended')
    expect(note).toContain('- shell command: "npm run dev -- --port 4000" (Dev server)')
    expect(note).toContain('Decide which you still need')
    expect(note).not.toContain('Continue where you stopped')
    expect(store.messages.loadMessages(id, 50).filter((m) => m.role === 'user')).toHaveLength(1)
    expect(lines(id).filter((l) => l.includes('Centralu was updated, which stopped background work of this session'))).toHaveLength(1)
    await eventually(() => f.files.size === 0)
    const c = host({ updateResume: f })
    await startNoticesRan()
    expect(c.claude.handles.has(id)).toBe(false)
  })

  it('a session whose conversation moved on after the stop (the person wrote first) is not woken for a list that names the old end; its neighbour is', async () => {
    const f = memoryUpdateFolder()
    const a = host({ updateResume: f })
    const moved = await withDevServer(a)
    const same = await withDevServer(a)
    await stopForUpdate(a)
    store.messages.appendMessages([{ sessionId: moved.id, seq: store.messages.nextSeq(moved.id), role: 'user', kind: 'text', payload: { text: 'hello again' }, ts: Date.now() }])
    const b = host({ updateResume: f })
    await eventually(() => sentTo(b, same.id).length === 1)
    await startNoticesRan()
    expect(b.claude.handles.has(moved.id)).toBe(false)
    await eventually(() => f.files.size === 0)
  })

  it('a host that starts to leave while the idle session wakes sends it no note, and the list stays for the next host, which sends it (#1902 review)', async () => {
    const f = memoryUpdateFolder()
    const a = host({ updateResume: f })
    const { id } = await withDevServer(a)
    await stopForUpdate(a)
    const b = host({ updateResume: f })
    let release: (() => void) | undefined
    const create = b.claude.createSession.bind(b.claude)
    b.claude.createSession = async (opts, emit) => {
      if (opts.sessionId === id) await new Promise<void>((r) => (release = r))
      return create(opts, emit)
    }
    await eventually(() => release !== undefined)
    expect(f.ids()).toEqual([id])
    const stopping = stopForUpdate(b)
    release!()
    await stopping
    expect(sentTo(b, id)).toHaveLength(0)
    expect(f.ids()).toEqual([id])
    const c = host({ updateResume: f })
    await eventually(() => sentTo(c, id).length === 1)
    expect(sentTo(c, id)[0]).toContain('- shell command: "npm run dev -- --port 4000"')
    await eventually(() => f.files.size === 0)
  })

  it('a session the stop left in a turn that no list continues is a quit, as before: reset, marked stopped, and not woken for the note', async () => {
    const f = memoryUpdateFolder()
    const a = host({ updateResume: f })
    const { id } = await withDevServer(a)
    await a.mgr.inputs.send(id, 'and now something else')
    await stopForUpdate(a)
    const [name, text] = [...f.files.entries()][0]!
    f.files.set(name, JSON.stringify({ ...JSON.parse(text), turns: [] }))
    const b = host({ updateResume: f })
    expect(info(b, id)).toMatchObject({ state: 'idle', interruption: { reason: 'quit' } })
    await startNoticesRan()
    expect(sentTo(b, id)).toHaveLength(0)
    expect(b.claude.handles.has(id)).toBe(false)
    expect(f.files.size).toBe(0)
  })

  it('an idle session that cannot be woken for the note is left at rest, not marked as quit; the list goes', async () => {
    const f = memoryUpdateFolder()
    const a = host({ updateResume: f })
    const { id } = await withDevServer(a)
    await stopForUpdate(a)
    const b = host({ updateResume: f })
    const create = b.claude.createSession.bind(b.claude)
    let tried = 0
    b.claude.createSession = async (opts, emit) => {
      if (opts.sessionId === id) {
        tried++
        throw new Error('its conversation is gone there')
      }
      return create(opts, emit)
    }
    await eventually(() => f.files.size === 0)
    expect(tried).toBe(1)
    expect(info(b, id).state).toBe('waiting_input')
    expect(info(b, id).interruption ?? null).toBeNull()
    expect(sentTo(b, id)).toHaveLength(0)
  })

  it('lists only a session holding something, and only for an update: an empty one and a quit list nothing', async () => {
    const f = memoryUpdateFolder()
    const a = host({ updateResume: f })
    const project = await trustedProject(a.mgr, root)
    const empty = (await a.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude' })).id
    const busy = (await withDevServer(a)).id
    await stopForUpdate(a)
    expect(f.ids()).toEqual([busy])
    expect(f.ids()).not.toContain(empty)
    const quit = memoryUpdateFolder()
    const b = host({ updateResume: quit })
    await withDevServer(b)
    await b.mgr.tenure.disposeAll()
    expect(quit.files.size).toBe(0)
  })

  it("a question the update closed reaches the agent as the update's, with the question, and a cut turn keeps its Continue", async () => {
    const f = memoryUpdateFolder()
    const a = host({ updateResume: f })
    const { id, handle } = await withDevServer(a)
    await a.mgr.inputs.send(id, 'now ask me something')
    handle.emit({ type: 'question_request', sessionId: id, requestId: 'q1', questions: [{ question: 'What should I eat for lunch?', header: '', options: [{ label: 'Sushi', description: '' }], multiSelect: false }] })
    expect(info(a, id)).toMatchObject({ state: 'waiting_approval' })
    await stopForUpdate(a)
    const b = host({ updateResume: f })
    await eventually(() => sentTo(b, id).length === 1)
    const note = sentTo(b, id)[0]!
    expect(note).toContain('Continue where you stopped. Check what already happened before repeating a step.')
    expect(note).toContain('The update closed a question before the person answered. The person did not refuse it')
    expect(note).toContain('- "What should I eat for lunch?"')
    expect(note).toContain('"npm run dev -- --port 4000"')
    expect(lines(id).filter((l) => l.includes('Centralu continued it on the new version'))).toHaveLength(1)
    await eventually(() => f.files.size === 0)
  })

  it('an approval the update closed is told the same way, and a session at rest holding none of this hears nothing', async () => {
    const f = memoryUpdateFolder()
    const a = host({ updateResume: f })
    const { id, handle } = await withDevServer(a)
    await a.mgr.inputs.send(id, 'delete the build folder')
    handle.emit({ type: 'approval_request', sessionId: id, requestId: 'r1', detail: { kind: 'command', command: 'rm -rf build', cwd: root } })
    handle.dispose = async () => handle.emit({ type: 'approval_resolved', sessionId: id, requestId: 'r1', decision: 'deny' })
    await stopForUpdate(a)
    const rows = store.messages.nextSeq(id) - 1
    expect(f.turns()).toEqual([{ id, seq: rows }])
    expect(JSON.parse([...f.files.values()][0]!).stopped[0].seq).toBe(rows)
    const b = host({ updateResume: f })
    await eventually(() => sentTo(b, id).length === 1)
    expect(sentTo(b, id)[0]).toContain('The update closed a card before the person answered it. They neither allowed nor refused it.')
  })
})

describe('a tool reconnecting for too long (#698)', () => {
  async function working(a: ReturnType<typeof host>) {
    const project = await trustedProject(a.mgr, root)
    const s = await a.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude' })
    await a.mgr.inputs.send(s.id, 'go')
    return { id: s.id, h: a.claude.handles.get(s.id)! }
  }

  it('is flagged once `retrying` outlasts the bound, and the flag goes when output flows again', async () => {
    const a = host()
    const { id, h } = await working(a)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => quiet.mockRestore())
    h.emit({ type: 'activity', sessionId: id, activity: 'retrying' })
    vi.advanceTimersByTime(RECONNECTING_FLAG_MS - 1000)
    expect(interruptions(id)).toEqual([])
    vi.advanceTimersByTime(2000)
    expect(info(a, id)).toMatchObject({ state: 'working', interruption: { reason: 'reconnecting' } })
    expect(store.sessions.listSessions().find((x) => x.id === id)?.interruption).toBeNull()

    h.emit({ type: 'usage_update', sessionId: id, tokens: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 } })
    vi.advanceTimersByTime(RECONNECTING_FLAG_MS * 2)
    expect(interruptions(id)).toHaveLength(1)
    const flagged = interruptions(id)[0]
    expect(flagged?.type === 'interruption' ? flagged.interruption?.at : undefined).toBe(info(a, id).interruption?.at)

    h.emit({ type: 'activity', sessionId: id, activity: null })
    expect(info(a, id).interruption).toBeNull()
    expect(interruptions(id).map((e) => e.type === 'interruption' && e.interruption?.reason)).toEqual(['reconnecting', undefined])
  })

  it('gives way to a message the closing process never took (#3111)', async () => {
    const a = host()
    const { id, h } = await working(a)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    h.emit({ type: 'activity', sessionId: id, activity: 'retrying' })
    vi.advanceTimersByTime(RECONNECTING_FLAG_MS + 1000)
    h.emit(undeliveredNotice(id, 1, 'were still queued when the session closed', ['and the docs'], true)!)
    h.emit({ type: 'state_change', sessionId: id, state: 'waiting_input', reason: 'interrupted' })
    expect(info(a, id).interruption).toMatchObject({ undelivered: true })
  })

  it('a deleted session leaves no reconnect clock behind', async () => {
    const a = host()
    const { id, h } = await working(a)
    h.emit({ type: 'activity', sessionId: id, activity: 'retrying' })
    const clocks = () => a.mgr.interruptions.reconnecting
    expect(clocks().has(id)).toBe(true)
    await a.mgr.archive.trash.trashSession(id)
    expect(clocks().has(id)).toBe(false)
  })

  it('a host that lets its sessions go leaves no reconnect clock running behind it', async () => {
    const a = host()
    const { id, h } = await working(a)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    h.emit({ type: 'activity', sessionId: id, activity: 'retrying' })
    await a.mgr.tenure.disposeAll()
    vi.advanceTimersByTime(RECONNECTING_FLAG_MS * 2)
    expect(interruptions(id)).toEqual([])
    expect(info(a, id).interruption ?? null).toBeNull()
  })

  it('a reconnect that starts while the host lets its processes go starts no clock on the leaving host', async () => {
    const a = host()
    const { id, h } = await working(a)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    h.dispose = async () => h.emit({ type: 'activity', sessionId: id, activity: 'retrying' })
    await a.mgr.tenure.disposeAll()
    vi.advanceTimersByTime(RECONNECTING_FLAG_MS * 2)
    expect(interruptions(id)).toEqual([])
  })

  it('silence alone is not flagged: a long build or a sleep looks the same', async () => {
    const a = host()
    const { id } = await working(a)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.advanceTimersByTime(RECONNECTING_FLAG_MS * 4)
    expect(info(a, id).interruption ?? null).toBeNull()
    expect(interruptions(id)).toEqual([])
  })

  it('a reconnect that recovers within the bound is never flagged', async () => {
    const a = host()
    const { id, h } = await working(a)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    h.emit({ type: 'activity', sessionId: id, activity: 'retrying' })
    vi.advanceTimersByTime(RECONNECTING_FLAG_MS / 2)
    h.emit({ type: 'activity', sessionId: id, activity: null })
    vi.advanceTimersByTime(RECONNECTING_FLAG_MS * 2)
    expect(interruptions(id)).toEqual([])
  })
})

describe('a turn a usage limit stopped (#1415)', () => {
  const S = 's1'
  const limitError = (message: string) => planLimit(S, message)
  const otherError = (message: string): NormalizedEvent => ({ type: 'error', sessionId: S, error: { code: 'internal', message, retryable: false } })

  it("the tool's limit event that ended a turn marks it limit; one at rest marks nothing", () => {
    const e: NormalizedEvent = { type: 'limit_reached', sessionId: S, resumeAt: new Date(5_000).toISOString() }
    expect(interruptionAfter(e, 1_000, true)).toEqual({ reason: 'limit', at: 1_000, resetAt: 5_000 })
    expect(interruptionAfter(e, 1_000, false)).toBeUndefined()
    expect(stopOf(e, { reason: 'limit', at: 1_000 }, false)).toBe('limit')
  })

  it("an error its tool calls a usage limit is a limit stop, with the tool's sentence; another error is not", () => {
    const limit = limitError("You've hit your limit · resets 1am (Europe/Berlin)")
    expect(interruptionAfter(limit, 1_000, true)).toMatchObject({ reason: 'limit', at: 1_000 })
    expect(stopOf(limit, interruptionAfter(limit, 1_000, true), false)).toBe('limit')
    expect(interruptionAfter(otherError('The model refused the request'), 1_000, true)).toBeNull()
    expect(interruptionAfter(limit, 1_000, false)).toBeUndefined()
  })

  it('an error at rest raises the stop that stands again, unseen and at its own time, unless it is the error of that limit', () => {
    const stop: Interruption = { reason: 'limit', at: 1, autoContinue: { tries: 0 } }
    const interruption = { ...stop, seen: true }
    expect(interruptionAfter(otherError('app-server exited (code 0)'), 1_000, false, { interruption })).toEqual({ ...stop, at: 1_000 })
    expect(interruptionAfter(limitError("You've hit your limit"), 1_000, false, { interruption })).toBeUndefined()
    expect(interruptionAfter(otherError('app-server exited (code 0)'), 1_000, false, {})).toBeUndefined()
  })

  it("says the limit's reset: the tool's data first, else the time its words name, else none", () => {
    const now = new Date(2026, 10, 20, 12, 0).getTime()
    const data = new Date(2026, 10, 20, 17, 0)
    expect(interruptionAfter({ type: 'limit_reached', sessionId: S, resumeAt: data.toISOString() }, now, true)).toEqual({ reason: 'limit', at: now, resetAt: data.getTime() })
    const codex = limitError("You've hit your usage limit. Upgrade to Pro or try again at Nov 23rd, 2026 5:02 PM.")
    expect(interruptionAfter(codex, now, true)).toMatchObject({ reason: 'limit', resetAt: new Date(2026, 10, 23, 17, 2).getTime() })
    expect(interruptionAfter(codex, now, true, { limit: { resumeAt: data.toISOString() } })).toMatchObject({ resetAt: data.getTime() })
    expect(interruptionAfter(limitError("You've hit your usage limit"), now, true)).not.toHaveProperty('resetAt')
    expect(interruptionAfter({ type: 'limit_reached', sessionId: S }, now, true)).toEqual({ reason: 'limit', at: now })
  })

  it("a limit report at rest gives a standing limit stop its reset, and touches nothing else", () => {
    const now = new Date(2026, 10, 20, 12, 0).getTime()
    const report = (at: Date): NormalizedEvent => ({ type: 'limit_reached', sessionId: S, resumeAt: at.toISOString() })
    const later = new Date(2026, 10, 20, 19, 0)
    const stop: Interruption = { reason: 'limit', at: 1, detail: 'try again later', autoContinue: { at: now + 1_800_000, tries: 0 } }
    expect(interruptionAfter(report(later), now, false, { interruption: stop })).toEqual({ ...stop, resetAt: later.getTime() })
    expect(interruptionAfter(report(later), now, false, { interruption: { ...stop, resetAt: later.getTime() } })).toBeUndefined()
    expect(interruptionAfter(report(later), now, false, { interruption: { reason: 'network', at: 1 } })).toBeUndefined()
    expect(interruptionAfter(report(later), now, false, {})).toBeUndefined()
    expect(interruptionAfter({ type: 'limit_reached', sessionId: S }, now, false, { interruption: stop })).toBeUndefined()
  })

  it("a credits or spend limit has no reset: its resumeAt is the primary window's, at the turn's end and at rest", () => {
    const now = new Date(2026, 10, 20, 12, 0).getTime()
    const window = new Date(2026, 10, 20, 15, 0).toISOString()
    const credits: NormalizedEvent = { type: 'limit_reached', sessionId: S, resumeAt: window, credits: true }
    expect(interruptionAfter(credits, now, true)).toEqual({ reason: 'limit', at: now })
    const words = limitError("You've hit your usage limit. Upgrade to Pro or try again at 5:02 PM.")
    expect(interruptionAfter(words, now, true, { limit: { resumeAt: window, credits: true } })).not.toHaveProperty('resetAt')
    const stop: Interruption = { reason: 'limit', at: 1 }
    expect(interruptionAfter(credits, now, false, { interruption: stop })).toBeUndefined()
    expect(interruptionAfter(credits, now, false, { interruption: { ...stop, resetAt: 5 } })).toEqual(stop)
  })
})
