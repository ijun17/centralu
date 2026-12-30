import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inInbox, type NormalizedEvent, type ProtocolError, type SessionInfo, type ToolName } from '@cc/protocol'
import { RpcError } from '../adapters/acp/connection.js'
import { resultEvents } from '../adapters/claude/turn-ending.js'
import { turnError } from '../adapters/codex/model-rejected.js'
import { recordedNotifications } from '../adapters/codex/recorded.test-helpers.js'
import { NO_LIMITS, type AgentAdapter } from '../adapters/contract.js'
import { grokFailure } from '../adapters/grok/shape.js'
import { openCodeRefusals } from '../adapters/opencode/refusal.js'
import { LIMIT_NOTE, NETWORK_NOTE, SIGN_IN_NOTE } from '../adapters/input-receipts.js'
import { usageLimit } from '../adapters/usage-limit.js'
import { MAIL_ACCEPT_MS } from '../mail/mail.test-helpers.js'
import { undeliveredNotice } from '../adapters/session-kit.js'
import { Store } from '../dev-services/store.js'
import { createRpcHandler } from '../rpc.js'
import { tempRoot } from '../temp-dir.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import { testHost } from '../test-host.js'
import { Adapter } from './turn-continue.test-helpers.js'
import { MAX_FAILED_PROBES, MAX_TRIES, PROBE_STEPS_MS, RESET_MARGIN_MS, STAGGER_MS, TICK_MS } from './turn-continue.js'
import { HOUR_MS, MINUTE_MS } from '../kernel/time-constants.js'

const planLimit = (message: string): ProtocolError => ({ code: 'internal', message, retryable: true, data: usageLimit(message, false) })

const NO_DNS = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"
const API = 'https://api.example.test'

const dir = tempRoot('auto-continue-')
let store: Store
let events: NormalizedEvent[]
let online: boolean
let probes: number

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  store = new Store()
  events = []
  online = false
  probes = 0
  vi.stubGlobal('fetch', async (url: string) => {
    probes++
    expect(url).toBe(API)
    if (!online) throw new TypeError('fetch failed')
    return new Response(null, { status: 404 })
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function host() {
  const adapter = new Adapter()
  adapter.apiUrl = () => API
  const codex = new Adapter('codex')
  const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter], ['codex', codex]])
  const mgr = testHost(store, adapters, (e) => events.push(e), undefined, { worktreeRoot: dir })
  const session = (id: string): SessionInfo => mgr.table.listSessions().find((s) => s.id === id)!
  return { mgr, adapter, codex, session, rpc: createRpcHandler(mgr, adapters) }
}

async function started(a: ReturnType<typeof host>) {
  const p = (await trustedProject(a.rpc, dir)) as { id: string }
  const s = (await a.rpc('agents.createSession', { projectId: p.id, cwd: dir, tool: 'claude' })) as { id: string }
  const handle = a.adapter.last
  handle.emit({ type: 'state_change', sessionId: s.id, state: 'working' })
  return { id: s.id, handle }
}

async function cutByNetwork(a = host()) {
  const { id, handle } = await started(a)
  handle.emit({ type: 'error', sessionId: id, error: { code: 'internal', message: NO_DNS, retryable: true } })
  return { a, id, handle }
}

const lines = (id: string, label: string) => events.filter((e) => e.type === 'notice' && e.sessionId === id && e.label === label) as Extract<NormalizedEvent, { type: 'notice' }>[]

describe('a turn the network stopped (#2238)', () => {
  it('waits while the API does not answer, and is continued with Centralu’s note once it does', async () => {
    const { a, id, handle } = await cutByNetwork()
    expect(a.session(id).state).toBe('error')
    expect(a.session(id).interruption).toMatchObject({ reason: 'network', autoContinue: { tries: 0 } })
    expect(a.session(id).interruption?.autoContinue?.at).toBeUndefined()
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[0] + PROBE_STEPS_MS[1] + TICK_MS)
    expect(probes).toBe(2)
    expect(handle.sent).toEqual([])
    online = true
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[2] + TICK_MS)
    expect(handle.sent).toEqual([NETWORK_NOTE])
    expect(lines(id, 'continue').at(-1)?.text).toBe('The network is back, so Centralu continued this turn.')
    expect(a.session(id).state).toBe('working')
    expect(a.session(id).interruption ?? null).toBeNull()
  })

  it('is continued all the same when it stands over a message its session never got, which stays (#3166)', async () => {
    const { a, id, handle } = await cutByNetwork()
    handle.emit(undeliveredNotice(id, 1, 'were still queued when the session closed', ['and the docs'], true)!)
    const { interruption } = a.session(id)
    expect(interruption).toMatchObject({ reason: 'network', autoContinue: { tries: 0 }, undelivered: true })
    online = true
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[0] + TICK_MS)
    expect(handle.sent).toEqual([NETWORK_NOTE])
    handle.emit({ type: 'turn_complete', sessionId: id })
    expect(a.session(id).interruption).toEqual({ reason: 'interrupted', at: interruption!.at, undelivered: true })
    expect(inInbox(a.session(id))).toBe(true)
  })

  it('goes on at once after the computer slept: a tick that came late probes now', async () => {
    const { a, id, handle } = await cutByNetwork()
    online = true
    vi.setSystemTime(Date.now() + 60 * 60_000)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(handle.sent).toEqual([NETWORK_NOTE])
    expect(a.session(id).state).toBe('working')
  })

  it('a finished turn of another session of the tool says the API answers: the wait ends without a probe', async () => {
    const a = host()
    const { id, handle } = await cutByNetwork(a)
    const other = await started(a)
    other.handle.emit({ type: 'turn_complete', sessionId: other.id })
    await vi.advanceTimersByTimeAsync(0)
    expect(probes).toBe(0)
    expect(handle.sent).toEqual([NETWORK_NOTE])
    expect(a.session(id).state).toBe('working')
  })

  it("is continued although a background agent's card is open, which stays (#3340)", async () => {
    const a = host()
    const { id, handle } = await started(a)
    handle.emit({ type: 'approval_request', sessionId: id, requestId: 'agent-1', detail: { kind: 'command', command: 'ls', cwd: '/' } })
    handle.emit({ type: 'error', sessionId: id, error: { code: 'internal', message: NO_DNS, retryable: true } })
    online = true
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[0] + TICK_MS)
    expect(handle.sent).toEqual([NETWORK_NOTE])
    expect(a.session(id).pendingApproval).toMatchObject({ requestId: 'agent-1' })
  })

  it("the person's Stop at rest reaches the tool while a card is open (#3328)", async () => {
    const a = host()
    const { id, handle } = await started(a)
    handle.emit({ type: 'approval_request', sessionId: id, requestId: 'agent-1', detail: { kind: 'command', command: 'ls', cwd: '/' } })
    handle.emit({ type: 'error', sessionId: id, error: { code: 'internal', message: NO_DNS, retryable: true } })
    await a.rpc('agents.interrupt', { sessionId: id })
    expect(handle.stops).toBe(1)
  })

  it(`is left for the person after ${MAX_TRIES.network} continues that the network ended again, each try waiting longer than the one before`, async () => {
    const { a, id, handle } = await cutByNetwork()
    online = true
    for (let i = 1; i <= MAX_TRIES.network; i++) {
      const step = PROBE_STEPS_MS[Math.min(i - 1, PROBE_STEPS_MS.length - 1)] ?? PROBE_STEPS_MS[0]
      await vi.advanceTimersByTimeAsync(step - TICK_MS)
      expect(handle.sent).toHaveLength(i - 1)
      await vi.advanceTimersByTimeAsync(2 * TICK_MS)
      expect(handle.sent).toHaveLength(i)
      handle.emit({ type: 'error', sessionId: id, error: { code: 'internal', message: NO_DNS, retryable: true } })
    }
    expect(a.session(id).interruption).toMatchObject({ reason: 'network', gaveUpAfter: MAX_TRIES.network })
    expect(a.session(id).interruption?.autoContinue).toBeUndefined()
    expect(events.filter((e) => e.type === 'interruption' && e.sessionId === id).at(-1)).toMatchObject({ interruption: { gaveUpAfter: MAX_TRIES.network } })
    expect(lines(id, 'continue').at(-1)?.text).toBe('The network is back, so Centralu continued this turn.')
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[4] * 2)
    expect(handle.sent).toHaveLength(MAX_TRIES.network)
  })

  it(`a probe that never answers leaves the stop for the person after ${MAX_FAILED_PROBES} tries, saying so`, async () => {
    const { a, id, handle } = await cutByNetwork()
    const last = PROBE_STEPS_MS[4]
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS.reduce((x, y) => x + y, 0) + (MAX_FAILED_PROBES - PROBE_STEPS_MS.length) * last - last)
    expect(a.session(id).interruption?.autoContinue).toBeDefined()
    await vi.advanceTimersByTimeAsync(last + TICK_MS)
    expect(probes).toBe(MAX_FAILED_PROBES)
    expect(a.session(id).interruption?.autoContinue).toBeUndefined()
    expect(lines(id, 'continue').at(-1)?.text).toBe("Centralu could not reach this tool's API for hours, so it does not continue this turn by itself. Send a message to go on.")
    online = true
    await vi.advanceTimersByTimeAsync(10 * last)
    expect(handle.sent).toEqual([])
  })

  it.each<[string, (w: Awaited<ReturnType<typeof cutByNetwork>>) => void]>([
    ['the API never answers', () => void (online = false)],
    ['the tool refuses the note', ({ handle }) => void (handle.refuseSend = true)],
    ['the conversation cannot be opened again', ({ a, id, handle }) => {
      handle.emit({ type: 'session_live', sessionId: id, live: false, reason: 'asleep' })
      a.adapter.failCreate = true
    }],
  ])('a stop already seen is back in the Inbox, said once, when the wait ends without going on: %s (#3098)', async (_why, breaks) => {
    const w = await cutByNetwork()
    const { a, id } = w
    await a.rpc('sessions.markRead', { sessionId: id, seq: a.session(id).lastSeq, at: a.session(id).interruption!.at })
    expect(inInbox(a.session(id))).toBe(false)
    const mark = events.length
    online = true
    breaks(w)
    await vi.advanceTimersByTimeAsync(MAX_FAILED_PROBES * PROBE_STEPS_MS[4])
    await vi.waitFor(() => expect(lines(id, 'continue').at(-1)).toMatchObject({ level: 'warning' }))
    expect(inInbox(a.session(id))).toBe(true)
    expect(store.sessions.listSessions().find((s) => s.id === id)!.interruption).toEqual(a.session(id).interruption)
    expect(events.slice(mark).filter((e) => e.type === 'interruption' && !e.interruption?.seen)).toHaveLength(1)
  })

  it('a note refused after its turn was cut again leaves the new wait, which goes on (#3098)', async () => {
    const { a, id, handle } = await cutByNetwork()
    online = true
    handle.slowTake()
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[0] + TICK_MS)
    handle.emit({ type: 'error', sessionId: id, error: { code: 'internal', message: NO_DNS, retryable: true } })
    handle.refuseHeld(new Error('the turn was over before the tool took the message'))
    await vi.advanceTimersByTimeAsync(0)
    expect(a.session(id).interruption).toMatchObject({ autoContinue: { tries: 1 } })
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[1] + TICK_MS)
    expect(handle.sent).toEqual([NETWORK_NOTE, NETWORK_NOTE])
    expect(a.session(id).state).toBe('working')
  })

  const said = (mark: number) => events.slice(mark).flatMap((e) => (e.type === 'interruption' ? [e.interruption] : []))
  const working = (id: string): NormalizedEvent => ({ type: 'state_change', sessionId: id, state: 'working' })

  async function handedOver(a = host(), before: (id: string) => Promise<unknown> = async () => {}) {
    const { id, handle } = await cutByNetwork(a)
    await before(id)
    const mark = events.length
    const take = handle.slowTake(false)
    online = true
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[0] + TICK_MS)
    expect(handle.sent).toEqual([NETWORK_NOTE])
    expect(said(mark)).toEqual([])
    return { a, id, handle, mark, take }
  }

  it.each(['before', 'after'])('a continue whose turn begins late is never said to be a stop left for the person; the tool took the note %s it began, and it counts as a try (#3211)', async (taken) => {
    const { a, id, handle, mark, take } = await handedOver()
    if (taken === 'before') take()
    handle.emit({ type: 'session_live', sessionId: id, live: true })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(said(mark)).toEqual([])
    handle.emit(working(id))
    take()
    await vi.advanceTimersByTimeAsync(0)
    expect(said(mark)).toEqual([null])
    handle.emit({ type: 'error', sessionId: id, error: { code: 'internal', message: NO_DNS, retryable: true } })
    expect(a.session(id).interruption?.autoContinue).toEqual({ tries: 1 })
  })

  it('a note counted as taken and refused once its turn runs says nothing of a continue that failed (#3211)', async () => {
    const { id, handle, mark } = await handedOver()
    await vi.advanceTimersByTimeAsync(MAIL_ACCEPT_MS)
    handle.emit(working(id))
    handle.refuseHeld(new Error('stopped'))
    await vi.advanceTimersByTimeAsync(0)
    expect(said(mark)).toEqual([null])
    expect(lines(id, 'continue').filter((l) => l.level === 'warning')).toEqual([])
  })

  it('a crash whose process fails a note counted as taken says nothing of a continue that failed; its error is stored after the card it closed (#3325)', async () => {
    const { id, handle } = await cutByNetwork()
    const mark = events.length
    handle.sendTracked = (text, observer) => {
      handle.sent.push(text)
      handle.dispose = async () => {
        handle.emit({ type: 'approval_resolved', sessionId: id, requestId: 'card', decision: 'deny' })
        observer!.fail(new Error('closed'))
      }
      return new Promise(() => {})
    }
    online = true
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[0] + TICK_MS + MAIL_ACCEPT_MS)
    expect(handle.sent).toEqual([NETWORK_NOTE])
    handle.emit({ type: 'error', sessionId: id, error: { code: 'adapter_crashed', message: 'gone', retryable: true } })
    await vi.advanceTimersByTimeAsync(0)
    expect(lines(id, 'continue').filter((l) => l.level === 'warning')).toEqual([])
    const last = store.messages.loadMessages(id, 2).map((r) => (r.payload as NormalizedEvent).type)
    expect(last).toEqual(['approval_resolved', 'error'])
    expect(events.slice(mark).flatMap((e) => (last.includes(e.type) ? [e.type] : []))).toEqual(last)
  })

  it('a turn the tool begins by itself ends the wait: nothing is sent after it', async () => {
    const { id, handle } = await cutByNetwork()
    const mark = events.length
    handle.emit(working(id))
    handle.emit({ type: 'turn_complete', sessionId: id })
    online = true
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[4])
    expect(said(mark)).toEqual([null])
    expect(handle.sent).toEqual([])
  })

  it.each<[string, (w: Awaited<ReturnType<typeof handedOver>>) => unknown]>([
    ['the tool refuses the note', ({ handle }) => handle.refuseHeld(new Error('no'))],
    ['the tool refuses the note after it was counted as taken', async ({ handle }) => {
      await vi.advanceTimersByTimeAsync(MAIL_ACCEPT_MS)
      handle.refuseHeld(new Error('no'))
    }],
    ['the tool fails, and then refuses the note', ({ id, handle }) => {
      handle.emit({ type: 'error', sessionId: id, error: { code: 'internal', message: 'no thread', retryable: true } })
      handle.refuseHeld(new Error('no'))
    }],
    ['its process goes after it took the note', ({ id, handle, take }) => {
      take()
      handle.emit({ type: 'session_live', sessionId: id, live: false, reason: 'asleep' })
    }],
    ['the person stops it', ({ a, id }) => a.rpc('agents.interrupt', { sessionId: id })],
  ])('a continue that was handed over and never began ends in an unseen stop, said once: %s (#3211)', async (_why, ends) => {
    const w = await handedOver()
    await ends(w)
    await vi.advanceTimersByTimeAsync(0)
    expect(said(w.mark)).toEqual([{ reason: 'network', at: expect.any(Number), detail: NO_DNS }])
    expect(store.sessions.listSessions().find((s) => s.id === w.id)!.interruption).toEqual(w.a.session(w.id).interruption)
  })

  it.each<[string, (w: Awaited<ReturnType<typeof handedOver>>) => unknown]>([
    ['a message of the person’s', ({ a, id }) => void a.mgr.inputs.send(id, 'go on')],
    ['Don’t continue', async ({ a, id }) => expect(await a.rpc('sessions.stopContinue', { sessionId: id })).toEqual({ ok: true, stopped: false })],
    ['the setting turned off', ({ a }) => void a.mgr.preferences.store.setUiPreferences({ continueOnNetwork: false })],
  ])('%s after the hand-over says no stop: the continue is on its way (#3211)', async (_what, act) => {
    const w = await handedOver()
    w.handle.sendTracked = undefined
    w.handle.send = (text) => void w.handle.sent.push(text)
    await act(w)
    await vi.advanceTimersByTimeAsync(0)
    expect(said(w.mark)).toEqual([])
    w.handle.emit(working(w.id))
    expect(said(w.mark)).toEqual([null])
  })

  it('a tool switch after the hand-over ends the stop and the wait: what the session loses later is said once (#3211)', async () => {
    const { a, id, mark } = await handedOver()
    await a.mgr.processes.switchTool(id, 'codex')
    expect(said(mark)).toEqual([null])
    a.mgr.events.onEvent(undeliveredNotice(id, 1, 'were still queued when the session closed', ['and the docs'], true)!)
    a.mgr.events.onEvent({ type: 'session_live', sessionId: id, live: false, reason: 'asleep' })
    expect(said(mark)).toEqual([null, { reason: 'interrupted', at: expect.any(Number), undelivered: true }])
  })

  it('a host that ends between the hand-over and the turn leaves an unseen stop, not a wait: nothing is continued twice (#3211)', async () => {
    const a = host()
    const { id } = await handedOver(a, (id) => a.rpc('sessions.markRead', { sessionId: id, seq: a.session(id).lastSeq, at: a.session(id).interruption!.at }))
    const b = host()
    expect(b.session(id).interruption).toEqual({ reason: 'network', at: expect.any(Number), detail: NO_DNS })
    expect(inInbox(b.session(id))).toBe(true)
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[4] * 2)
    expect(b.adapter.created).toEqual([])
  })

  it('two sessions that one answer of the API sets free each say only their own turn (#3211)', async () => {
    const a = host()
    const one = await cutByNetwork(a)
    const two = await cutByNetwork(a)
    for (const { handle } of [one, two]) handle.slowTake(false)
    const mark = events.length
    online = true
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[0] + TICK_MS + STAGGER_MS)
    expect([one.handle.sent, two.handle.sent]).toEqual([[NETWORK_NOTE], [NETWORK_NOTE]])
    expect(said(mark)).toEqual([])
    one.handle.emit(working(one.id))
    expect(said(mark)).toEqual([null])
    two.handle.refuseHeld(new Error('no'))
    await vi.advanceTimersByTimeAsync(0)
    expect(said(mark)).toEqual([null, { reason: 'network', at: expect.any(Number), detail: NO_DNS }])
  })

  it('a finished turn starts the count over', async () => {
    const { a, id, handle } = await cutByNetwork()
    online = true
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[0] + TICK_MS)
    handle.emit({ type: 'error', sessionId: id, error: { code: 'internal', message: NO_DNS, retryable: true } })
    expect(a.session(id).interruption?.autoContinue?.tries).toBe(1)
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[1] + TICK_MS)
    expect(handle.sent).toHaveLength(2)
    handle.emit({ type: 'turn_complete', sessionId: id })
    handle.emit({ type: 'state_change', sessionId: id, state: 'working' })
    handle.emit({ type: 'error', sessionId: id, error: { code: 'internal', message: NO_DNS, retryable: true } })
    expect(a.session(id).interruption?.autoContinue?.tries).toBe(0)
  })

  it.each([
    ['Don’t continue', async (a: ReturnType<typeof host>, id: string) => expect(await a.rpc('sessions.stopContinue', { sessionId: id })).toEqual({ ok: true, stopped: true })],
    ['a message of the person’s, which carries the work on', async (a: ReturnType<typeof host>, id: string) => void (await a.mgr.inputs.send(id, 'go on'))],
    ['a Stop', async (a: ReturnType<typeof host>, id: string) => void (await a.rpc('agents.interrupt', { sessionId: id }))],
    ['the session going to the trash', async (a: ReturnType<typeof host>, id: string) => void (await a.rpc('agents.deleteSession', { sessionId: id }))],
  ])('is cancelled by %s: nothing of Centralu’s is sent', async (_, act) => {
    const { a, id } = await cutByNetwork()
    const handle = a.adapter.last
    await act(a, id)
    online = true
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[4] * 2)
    expect(handle.sent.filter((t) => t === NETWORK_NOTE)).toEqual([])
    const s = a.mgr.table.listSessions().find((x) => x.id === id)
    expect(s?.interruption?.autoContinue).toBeUndefined()
  })

  it('a tool switch drops the wait and the stop: the new tool is never woken with it (#2999)', async () => {
    const { a, id } = await cutByNetwork()
    await a.mgr.processes.switchTool(id, 'codex')
    expect(a.session(id).interruption ?? null).toBeNull()
    expect(events.filter((e) => e.type === 'interruption' && e.sessionId === id).at(-1)).toMatchObject({ interruption: null })
    expect(store.sessions.listSessions().find((s) => s.id === id)?.interruption ?? null).toBeNull()
    online = true
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[4])
    expect(a.codex.created).toEqual([])
    expect(a.session(id).state).toBe('idle')
  })

  it('is not armed with the setting off, and the stop keeps its Continue', async () => {
    const a = host()
    a.mgr.preferences.store.setUiPreferences({ continueOnNetwork: false })
    const { id, handle } = await cutByNetwork(a)
    expect(a.session(id).interruption).toEqual({ reason: 'network', at: expect.any(Number), detail: NO_DNS })
    online = true
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[4] * 2)
    expect(handle.sent).toEqual([])
  })

  it('outlives the host: the next host on the same store takes the stored wait up again', async () => {
    const { a, id } = await cutByNetwork()
    await a.mgr.tenure.disposeAll()
    const b = host()
    expect(b.session(id).interruption?.autoContinue).toEqual({ tries: 0 })
    online = true
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[0] + TICK_MS + STAGGER_MS)
    await vi.waitFor(() => expect(b.adapter.last?.sent).toEqual([NETWORK_NOTE]))
    expect(b.adapter.created).toHaveLength(1)
  })
})

describe('a turn a lost sign-in stopped (#3484)', () => {
  function signedOut(a = host()) {
    const found: { signInStamp?: string; checks: number } = { signInStamp: 'old', checks: 0 }
    a.adapter.detect = async () => {
      found.checks++
      return { tool: 'claude', installed: true, loggedIn: true, detail: 'fake', ...(found.signInStamp === undefined ? {} : { signInStamp: found.signInStamp }) }
    }
    const create = a.adapter.createSession.bind(a.adapter)
    a.adapter.createSession = async (opts, emit) => Object.assign(await create(opts, emit), { externalId: `conversation of ${opts.sessionId}` })
    const refuse = (id: string) => a.adapter.created.findLast((h) => h.sessionId === id)!.emit({ type: 'error', sessionId: id, error: { code: 'not_logged_in', message: 'Login expired', retryable: false } })
    const sent = (id: string) => a.adapter.created.filter((h) => h.sessionId === id).flatMap((h) => h.sent)
    return { a, found, refuse, sent }
  }

  it('waits however long the sign-in takes, and goes on in a new process', async () => {
    const { a, found, refuse, sent } = signedOut()
    const { id } = await started(a)
    refuse(id)
    await vi.advanceTimersByTimeAsync((MAX_FAILED_PROBES + 5) * PROBE_STEPS_MS[4])
    expect(a.session(id).interruption).toMatchObject({ reason: 'sign_in', autoContinue: { tries: 0 } })
    expect(sent(id)).toEqual([])
    found.signInStamp = 'new'
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[4] + TICK_MS)
    await vi.waitFor(() => expect(sent(id)).toEqual([SIGN_IN_NOTE]))
    expect(a.adapter.created).toHaveLength(2)
    expect(a.session(id)).toMatchObject({ state: 'working', interruption: null })
    expect(probes).toBe(0)
  })

  it('goes on at the next tick when the sign-in is made through Centralu', async () => {
    const { a, found, refuse, sent } = signedOut()
    const { id } = await started(a)
    refuse(id)
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[0] + PROBE_STEPS_MS[1] + PROBE_STEPS_MS[2] + PROBE_STEPS_MS[3] + TICK_MS)
    const setup = { install: 'terminal', signIn: 'terminal' } as const
    a.mgr.signIns.changed('claude', { ...setup, state: 'signing_in' })
    found.signInStamp = 'new'
    a.mgr.signIns.changed('claude', { ...setup, state: 'signed_out' })
    await vi.advanceTimersByTimeAsync(TICK_MS)
    await vi.waitFor(() => expect(sent(id)).toEqual([SIGN_IN_NOTE]))
  })

  it(`is left for the person after ${MAX_TRIES.sign_in} continues that were refused again, for a tool that gives no stamp`, async () => {
    const { a, found, refuse, sent } = signedOut()
    delete found.signInStamp
    const { id } = await started(a)
    refuse(id)
    for (let n = 1; n <= MAX_TRIES.sign_in; n++) {
      await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[4] + TICK_MS)
      await vi.waitFor(() => expect(sent(id)).toHaveLength(n))
      refuse(id)
    }
    expect(a.session(id).interruption).toMatchObject({ reason: 'sign_in', gaveUpAfter: MAX_TRIES.sign_in })
    expect(a.session(id).interruption?.autoContinue).toBeUndefined()
  })

  it('goes on when another turn of the tool shows that the sign-in works', async () => {
    const { a, refuse, sent } = signedOut()
    const { id } = await started(a)
    const other = await started(a)
    a.mgr.signIns.detected('claude', { state: 'ready', install: 'terminal', signIn: 'terminal' }, 'old')
    refuse(id)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    other.handle.emit({ type: 'turn_complete', sessionId: other.id })
    await vi.advanceTimersByTimeAsync(TICK_MS)
    await vi.waitFor(() => expect(sent(id)).toEqual([SIGN_IN_NOTE]))
  })

  it("follows the network's setting", async () => {
    const { a, found, refuse, sent } = signedOut()
    a.mgr.preferences.store.setUiPreferences({ continueOnNetwork: false })
    const { id } = await started(a)
    refuse(id)
    expect(a.session(id).interruption).toEqual({ reason: 'sign_in', at: expect.any(Number), detail: 'Login expired' })
    found.signInStamp = 'new'
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[4])
    expect(sent(id)).toEqual([])
  })

  it('a network stop of the same tool waits for the network alone', async () => {
    const { a, found, refuse, sent } = signedOut()
    const lost = await started(a)
    refuse(lost.id)
    const { id } = await cutByNetwork(a)
    found.signInStamp = 'new'
    await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[0] + TICK_MS)
    await vi.waitFor(() => expect(sent(lost.id)).toEqual([SIGN_IN_NOTE]))
    expect(sent(id)).toEqual([])
    expect(a.session(id).interruption).toMatchObject({ reason: 'network', autoContinue: { tries: 0 } })
  })
})

describe('a turn a usage limit stopped (#1415)', () => {
  async function limited(resetInMs: number | null, extra: Partial<Extract<NormalizedEvent, { type: 'limit_reached' }>> = {}) {
    const a = host()
    const { id, handle } = await started(a)
    const resumeAt = resetInMs === null ? undefined : new Date(Date.now() + resetInMs).toISOString()
    handle.emit({ type: 'limit_reached', sessionId: id, resumeAt, windowMins: 300, ...extra })
    handle.emit({ type: 'error', sessionId: id, error: planLimit("You've hit your session limit · resets 1:20am") })
    return { a, id, handle }
  }

  it('is continued at the reset and its margin, not before', async () => {
    const { a, id, handle } = await limited(HOUR_MS)
    const wait = a.session(id).interruption
    expect(wait).toMatchObject({ reason: 'limit', autoContinue: { tries: 0 } })
    expect(wait!.autoContinue!.at).toBe(Date.now() + HOUR_MS + RESET_MARGIN_MS)
    await vi.advanceTimersByTimeAsync(HOUR_MS + RESET_MARGIN_MS - TICK_MS)
    expect(handle.sent).toEqual([])
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(handle.sent).toEqual([LIMIT_NOTE])
    expect(lines(id, 'continue').at(-1)?.text).toBe('The usage limit reset, so Centralu continued this turn.')
    expect(probes).toBe(0)
  })

  it(`after ${MAX_TRIES.limit} continues that hit the limit again, the stop keeps its reset and says Centralu gave up (#2360)`, async () => {
    const { a, id, handle } = await limited(HOUR_MS)
    for (let i = 1; i <= MAX_TRIES.limit; i++) {
      await vi.advanceTimersByTimeAsync(HOUR_MS + RESET_MARGIN_MS)
      expect(handle.sent).toHaveLength(i)
      handle.emit({ type: 'limit_reached', sessionId: id, resumeAt: new Date(Date.now() + HOUR_MS).toISOString(), windowMins: 300 })
      handle.emit({ type: 'error', sessionId: id, error: planLimit("You've hit your session limit · resets 1:20am") })
    }
    const reset = Date.now() + HOUR_MS
    expect(a.session(id).interruption).toMatchObject({ reason: 'limit', resetAt: reset, gaveUpAfter: MAX_TRIES.limit })
    expect(a.session(id).interruption?.autoContinue).toBeUndefined()
    expect(lines(id, 'continue').at(-1)?.text).toBe('The usage limit reset, so Centralu continued this turn.')
    handle.emit({ type: 'limit_reached', sessionId: id, resumeAt: new Date(reset + HOUR_MS).toISOString(), windowMins: 300 })
    expect(a.session(id).interruption).toMatchObject({ resetAt: reset + HOUR_MS, gaveUpAfter: MAX_TRIES.limit })
    await vi.advanceTimersByTimeAsync(3 * HOUR_MS)
    expect(handle.sent).toHaveLength(MAX_TRIES.limit)
  })

  it("a Codex 429 with no reset in its data continues at the time its words say, not 30 minutes on", async () => {
    vi.setSystemTime(new Date(2026, 10, 13, 17, 30))
    const a = host()
    const { id } = await started(a)
    a.adapter.last.emit({ type: 'error', sessionId: id, error: planLimit("You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), or try again at 6:17 PM.") })
    expect(a.session(id).interruption?.autoContinue?.at).toBe(new Date(2026, 10, 13, 18, 17).getTime() + RESET_MARGIN_MS)
  })

  it("a Codex limit report at rest after a stop that named no reset gives the stop its reset, and the wait goes by it", async () => {
    vi.setSystemTime(new Date(2026, 10, 13, 17, 30))
    const a = host()
    const { id, handle } = await started(a)
    handle.emit({ type: 'error', sessionId: id, error: planLimit("You've hit your usage limit. Upgrade to Pro or try again later.") })
    expect(a.session(id).interruption?.resetAt).toBeUndefined()
    const reset = new Date(2026, 10, 13, 19, 0)
    handle.emit({ type: 'limit_reached', sessionId: id, resumeAt: reset.toISOString(), usedPercent: 100 })
    expect(a.session(id).interruption).toMatchObject({ reason: 'limit', resetAt: reset.getTime(), autoContinue: { at: reset.getTime() + RESET_MARGIN_MS, tries: 0 } })
    expect(a.session(id).limit?.resumeAt).toBe(reset.toISOString())
    await vi.advanceTimersByTimeAsync(31 * 60_000)
    expect(handle.sent).toEqual([])
    await vi.advanceTimersByTimeAsync(reset.getTime() + RESET_MARGIN_MS - Date.now() + TICK_MS)
    expect(handle.sent).toEqual([LIMIT_NOTE])
  })

  it("Don't continue keeps the limit's reset on the stop, and a later report still updates it", async () => {
    const { a, id } = await limited(60 * 60_000)
    const first = a.session(id).interruption!.resetAt!
    expect(await a.rpc('sessions.stopContinue', { sessionId: id })).toEqual({ ok: true, stopped: true })
    expect(a.session(id).interruption).toMatchObject({ reason: 'limit', resetAt: first })
    expect(a.session(id).interruption?.autoContinue).toBeUndefined()
    const later = new Date(first + 2 * 60 * 60_000)
    a.adapter.last.emit({ type: 'limit_reached', sessionId: id, resumeAt: later.toISOString() })
    expect(a.session(id).interruption).toMatchObject({ reason: 'limit', resetAt: later.getTime() })
    expect(a.session(id).interruption?.autoContinue).toBeUndefined()
  })

  it('a Codex credits limit does not reset with time and waits for the person', async () => {
    const { a, id, handle } = await limited(60_000, { credits: true })
    expect(a.session(id).interruption).toMatchObject({ reason: 'limit' })
    expect(a.session(id).interruption?.resetAt).toBeUndefined()
    expect(a.session(id).interruption?.autoContinue).toBeUndefined()
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
    expect(handle.sent).toEqual([])
  })

  it("a Codex credits limit said after the turn's error takes the wait away again", async () => {
    const a = host()
    const { id, handle } = await started(a)
    handle.emit({ type: 'error', sessionId: id, error: planLimit("You've hit your usage limit. Upgrade to Pro or try again later.") })
    expect(a.session(id).interruption).toMatchObject({ reason: 'limit', autoContinue: { tries: 0 } })
    handle.emit({ type: 'limit_reached', sessionId: id, credits: true, resumeAt: new Date(Date.now() + 60 * 60_000).toISOString() })
    expect(a.session(id).interruption).toMatchObject({ reason: 'limit' })
    expect(a.session(id).interruption?.autoContinue).toBeUndefined()
    expect(a.session(id).interruption?.resetAt).toBeUndefined()
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
    expect(handle.sent).toEqual([])
  })

  it("a Codex error at rest that says money is spent takes away the wait its account report armed", async () => {
    const a = host()
    const { id, handle } = await started(a)
    handle.emit({ type: 'limit_reached', sessionId: id, resumeAt: new Date(Date.now() + HOUR_MS).toISOString() })
    expect(a.session(id).interruption).toMatchObject({ reason: 'limit', autoContinue: { tries: 0 } })
    handle.emit({ type: 'error', sessionId: id, error: turnError('You hit your spend cap set in your workspace.', 'usageLimitExceeded') })
    expect(a.session(id).interruption).toMatchObject({ reason: 'limit' })
    expect(a.session(id).interruption?.autoContinue).toBeUndefined()
    expect(a.session(id).interruption?.resetAt).toBeUndefined()
    await vi.advanceTimersByTimeAsync(24 * HOUR_MS)
    expect(handle.sent).toEqual([])
  })

  it("a 429 or a quota that is not the account's own limit is no limit stop, and waits for nothing", async () => {
    const a = host()
    const { id } = await started(a)
    a.adapter.last.emit({ type: 'error', sessionId: id, error: { code: 'internal', message: '429 rate_limit_error: too many requests', retryable: true } })
    expect(a.session(id).interruption ?? null).toBeNull()
  })

  it('sessions of one tool that clear together go a few seconds apart', async () => {
    const a = host()
    const at = new Date(Date.now() + 60_000).toISOString()
    const first = await started(a)
    const second = await started(a)
    for (const s of [first, second]) s.handle.emit({ type: 'limit_reached', sessionId: s.id, resumeAt: at })
    await vi.advanceTimersByTimeAsync(60_000 + RESET_MARGIN_MS)
    expect([first.handle.sent, second.handle.sent]).toEqual([[LIMIT_NOTE], []])
    await vi.advanceTimersByTimeAsync(STAGGER_MS)
    expect(second.handle.sent).toEqual([LIMIT_NOTE])
  })

  it('with the setting off it is not armed', async () => {
    const a = host()
    a.mgr.preferences.store.setUiPreferences({ continueAfterLimit: false })
    const { id, handle } = await started(a)
    handle.emit({ type: 'limit_reached', sessionId: id, resumeAt: new Date(Date.now() + 1000).toISOString() })
    expect(a.session(id).interruption).toMatchObject({ reason: 'limit' })
    expect(a.session(id).interruption?.autoContinue).toBeUndefined()
  })
})

const TEN = new Date(2026, 10, 13, 10, 0).getTime()
const OPENCODE_ID = 'ses_1'

type Failure = Extract<NormalizedEvent, { type: 'error' }>['error']

const claude = (result: string): Failure => {
  const e = resultEvents({ subtype: 'success', is_error: true, result }, 's').at(-1)
  if (e?.type !== 'error') throw new Error('not a failed turn')
  return e.error
}
const acp = (message: string, data: unknown): Failure => ({ code: 'internal', message, retryable: true, ...(data ? { data } : {}) })
const openCode = (words: string): Failure => {
  const line = `message="stream error" providerID=opencode-go modelID=m session.id=${OPENCODE_ID} small=false agent=build error.error="AI_APICallError: ${words}"`
  const refusal = openCodeRefusals(async () => NO_LIMITS)(line, OPENCODE_ID)
  return acp(words, refusal?.limit)
}
const grok = (code: number, data?: unknown): Failure => acp('Rate limited', grokFailure(new RpcError(code, 'Rate limited', data)))
const codexRecorded429 = (): Failure => {
  const turn = recordedNotifications('rate-limited', 'turn/completed').map((n) => (n.params as { turn: { error?: { message: string; codexErrorInfo: unknown } } }).turn).find((t) => t.error)
  return turnError(turn!.error!.message, turn!.error!.codexErrorInfo)
}

const HALF_HOUR = 30 * MINUTE_MS
const NOT_A_LIMIT = { fact: undefined, stop: null }
const RETRIED = { fact: { reason: 'rate_limited' }, stop: null }
const SPENT = { fact: { reason: 'usage_limit', credits: true }, stop: { resetsIn: undefined, continuesIn: undefined } }
const UNTIMED = { fact: { reason: 'usage_limit' }, stop: { resetsIn: undefined, continuesIn: HALF_HOUR } }
const resets = (ms: number) => ({ fact: { reason: 'usage_limit', resumeAt: new Date(TEN + ms).toISOString() }, stop: { resetsIn: ms, continuesIn: ms + RESET_MARGIN_MS } })

type Row = [tool: string, what: string, failure: () => Failure, expected: { fact: object | undefined; stop: { resetsIn: number | undefined; continuesIn: number | undefined } | null }]

const ROWS: Row[] = [
  ['Claude', 'plan limit', () => claude("You've hit your session limit · resets 1pm"), resets(3 * HOUR_MS)],
  ['Claude', 'plan limit without a time', () => claude('Claude AI usage limit reached'), UNTIMED],
  ['Claude', 'rate limit', () => claude('429 rate_limit_error: too many requests'), NOT_A_LIMIT],
  ['Claude', 'spent money', () => claude('Credit balance is too low'), NOT_A_LIMIT],
  ['Claude', 'other error', () => claude('The model refused the request'), NOT_A_LIMIT],
  ['Codex', 'plan limit', () => turnError("You've hit your usage limit. Upgrade to Pro, or try again at 1:00 PM.", 'usageLimitExceeded'), resets(3 * HOUR_MS)],
  ['Codex', 'plan limit without a time', () => turnError("You've hit your usage limit. Upgrade to Pro or try again later.", 'usageLimitExceeded'), UNTIMED],
  ['Codex', 'plan limit with no kind', () => turnError("You've hit your usage limit."), UNTIMED],
  ['Codex', 'recorded 429', codexRecorded429, RETRIED],
  ['Codex', 'credits spent', () => turnError('Your workspace is out of credits. Add credits to continue.', 'usageLimitExceeded'), SPENT],
  ['Codex', 'spend cap', () => turnError('You hit your spend cap set in your workspace. Increase your spend cap to continue.', 'usageLimitExceeded'), SPENT],
  ['Codex', 'plan without Codex', () => turnError('To use Codex with your plan, upgrade it.', 'usageLimitExceeded'), SPENT],
  ['Codex', 'project spend limit', () => turnError("You've hit your project spend limit.", 'projectSpendLimitExceeded'), SPENT],
  ['Codex', 'API key spend limit', () => turnError('The key reached its limit.', 'apiKeySpendLimitExceeded'), SPENT],
  ['Codex', 'organization spend limit that names a day', () => turnError('The organization reached its limit. It resets in 3 days.', 'organizationSpendLimitExceeded'), SPENT],
  ['Codex', 'other error', () => turnError('The model refused the request', 'other'), NOT_A_LIMIT],
  ['OpenCode', 'plan limit', () => openCode('5-hour usage limit reached. Resets in 3 hours. To continue using this model now, enable usage from your available balance'), resets(3 * HOUR_MS)],
  ['OpenCode', 'limit it would sit out', () => openCode('Subscription quota exceeded. Retry in 3 hours.'), resets(3 * HOUR_MS)],
  ['OpenCode', 'plan limit without a time', () => openCode('Free usage limit reached. Subscribe to continue.'), UNTIMED],
  ['OpenCode', 'rate limit', () => openCode('Quota exceeded for metric: requests, limit: 10. Please retry in 41s.'), NOT_A_LIMIT],
  ['OpenCode', 'day’s quota that speaks of billing and names its end', () => openCode('You exceeded your current quota, please check your plan and billing details. Please retry in 3h0m5s.'), resets(3 * HOUR_MS)],
  ['OpenCode', 'spent money', () => openCode('You exceeded your current quota, please check your plan and billing details.'), SPENT],
  ['OpenCode', 'other error', () => openCode('Cannot connect to the model'), NOT_A_LIMIT],
  ['Grok Build', 'free plan', () => grok(-32003, 'API error (status 429 Too Many Requests): subscription:free-usage-exhausted: 601362/600000'), UNTIMED],
  ['Grok Build', 'rate limit', () => grok(-32003, 'Requests per Minute (actual/limit): 22/21'), RETRIED],
  ['Grok Build', 'spent money', () => grok(-32603, { http_status: 402 }), SPENT],
  ['Grok Build', 'other error', () => grok(-32603), NOT_A_LIMIT],
  ['Antigravity', 'plan limit, whose form no recording shows', () => acp("You've hit your usage limit", undefined), NOT_A_LIMIT],
]

describe('what a tool says about its failed turn is what the session shows and does', () => {
  it.each(ROWS)('%s, %s', async (_tool, _what, failure, { fact, stop }) => {
    vi.setSystemTime(TEN)
    const error = failure()
    expect(error.data).toEqual(fact)
    const a = host()
    const { id, handle } = await started(a)
    handle.emit({ type: 'error', sessionId: id, error })
    const { interruption } = a.session(id)
    const since = (at: number | undefined) => (at === undefined ? undefined : at - TEN)
    expect(interruption ? { reason: interruption.reason, resetsIn: since(interruption.resetAt), continuesIn: since(interruption.autoContinue?.at) } : null).toEqual(stop && { reason: 'limit', ...stop })
  })
})
