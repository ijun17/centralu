import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RpcClient, type RpcClientOptions } from './rpc-client.js'
import { SessionInfo, liveBackgroundTasks } from '@cc/protocol'
import { currentSession, missingDefaults, withoutDefaultedFields } from '../../../protocol/src/test-helpers.js'

const resultFault = vi.hoisted(() => ({ next: null as Error | null }))
vi.mock('@cc/protocol/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('@cc/protocol')>()
  return {
    ...real,
    parseRpcResult: ((method, raw) => {
      const fault = resultFault.next
      resultFault.next = null
      if (fault) throw fault
      return real.parseRpcResult(method, raw)
    }) as typeof real.parseRpcResult,
  }
})

class FakeWebSocket {
  static instances: FakeWebSocket[] = []
  static get last(): FakeWebSocket {
    return FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!
  }
  readyState = 0
  sent: string[] = []
  onopen: (() => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(public url: string) {
    FakeWebSocket.instances.push(this)
  }
  send(data: string): void {
    this.sent.push(data)
  }
  close(): void {
    this.readyState = 3
  }
  open(): void {
    this.readyState = 1
    this.onopen?.()
  }
  ready(hello: Record<string, unknown> = {}): void {
    this.open()
    this.receive({ kind: 'hello_ok', protocolVersion: 1, resyncRequired: false, currentSeq: 0, streamEpoch: 'epoch-a', ...hello })
  }
  receive(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent)
  }
  drop(): void {
    this.readyState = 3
    this.onclose?.()
  }
}

function makeClient(opts?: Partial<Omit<RpcClientOptions, 'url' | 'token' | 'WebSocketImpl'>>): RpcClient {
  return new RpcClient({
    url: 'ws://127.0.0.1:1/',
    token: 't',
    WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
    nextFrame: (deliver) => {
      deliver()
      return () => {}
    },
    ...opts,
  })
}

function frames() {
  let due: (() => void) | null = null
  return {
    nextFrame: (deliver: () => void) => {
      due = deliver
      return () => {
        due = null
      }
    },
    next: () => {
      const run = due
      due = null
      run?.()
    },
  }
}

function lastRpcId(ws: FakeWebSocket): string {
  const frames = ws.sent.map((s) => JSON.parse(s) as { kind: string; id?: string }).filter((f) => f.kind === 'rpc')
  return frames[frames.length - 1]!.id!
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeWebSocket.instances = []
})

afterEach(() => {
  vi.useRealTimers()
})

describe('RpcClient unreadable response (dogfooding)', () => {
  it('even a failure response that fails validation ends the call — carrying its explanation as-is', async () => {
    const rpc = makeClient()
    rpc.connect()
    const ws = FakeWebSocket.last
    ws.ready()

    const call = rpc.call('fs.readFile', { projectId: 'p', path: 'item.yml' })
    ws.receive({
      kind: 'res',
      id: lastRpcId(ws),
      ok: false,
      error: { code: 'ENOENT', message: 'ENOENT: no such file or directory', retryable: false },
    })

    await expect(call).rejects.toThrow('ENOENT: no such file or directory')
    rpc.close()
  })

  it('a failure response passes on what the host said beside the message (#3216)', async () => {
    const rpc = makeClient()
    rpc.connect()
    const ws = FakeWebSocket.last
    ws.ready()

    const call = rpc.call('agents.send', { sessionId: 's', text: 'hello' })
    ws.receive({
      kind: 'res',
      id: lastRpcId(ws),
      ok: false,
      error: { code: 'internal', message: 'The link dropped', retryable: false, data: { reason: 'dropped' } },
    })

    await expect(call).rejects.toMatchObject({ code: 'internal', data: { reason: 'dropped' } })
    rpc.close()
  })

  it('still ignores a strange frame that is not a call being waited for', async () => {
    const rpc = makeClient()
    rpc.connect()
    const ws = FakeWebSocket.last
    ws.ready()

    const call = rpc.call('sessions.list', {})
    ws.receive({ kind: 'res', id: 'nobody-waits-for-this', ok: false, error: { code: 'ENOENT', message: 'x' } })
    ws.receive({ kind: 'wat', hello: 1 })
    ws.receive({ kind: 'res', id: lastRpcId(ws), ok: true, result: { sessions: [] } })

    await expect(call).resolves.toMatchObject({ sessions: [] })
    rpc.close()
  })
})

describe('RpcClient — an older host\'s answers get the defaults the protocol added since (#280)', () => {
  it('a session list with every defaulted field left out arrives with all of them filled in', async () => {
    const rpc = makeClient()
    rpc.connect()
    const ws = FakeWebSocket.last
    ws.ready()

    const call = rpc.call('sessions.list', {})
    ws.receive({ kind: 'res', id: lastRpcId(ws), ok: true, result: [withoutDefaultedFields(SessionInfo, currentSession('s1'))] })

    const sessions = await call
    expect(missingDefaults(SessionInfo.array(), sessions)).toEqual([])
    expect(liveBackgroundTasks(sessions[0]!.backgroundTasks)).toEqual([])
    rpc.close()
  })
})

describe('RpcClient rejects in-flight calls on disconnect (U1)', () => {
  it('an RPC sent with no answer yet is rejected as unknown, not retryable, when the connection drops', async () => {
    const rpc = makeClient()
    rpc.connect()
    const ws = FakeWebSocket.last
    ws.ready()

    const call = rpc.call('sessions.list', {})
    ws.drop()

    await expect(call).rejects.toMatchObject({ code: 'connection_lost', retryable: false })
    await expect(call).rejects.toThrow('Connection lost before an answer came — the host may or may not have done this')
    rpc.close()
  })

  it('an RPC that was only queued (never sent) while disconnected is not rejected, and is sent and resolved after reconnecting', async () => {
    const rpc = makeClient()
    rpc.connect()
    const ws1 = FakeWebSocket.last
    ws1.ready()
    ws1.drop()

    const call = rpc.call('sessions.list', {})

    await vi.advanceTimersByTimeAsync(1000)
    const ws2 = FakeWebSocket.last
    expect(ws2).not.toBe(ws1)
    ws2.ready()

    const id = lastRpcId(ws2)
    ws2.receive({ kind: 'res', id, ok: true, result: [] })
    await expect(call).resolves.toEqual([])
    rpc.close()
  })

  it('a queued call sent after reconnecting (now in-flight) is still rejected on the next disconnect', async () => {
    const rpc = makeClient()
    rpc.connect()
    FakeWebSocket.last.ready()
    FakeWebSocket.last.drop()

    const call = rpc.call('sessions.list', {})
    await vi.advanceTimersByTimeAsync(1000)
    const ws2 = FakeWebSocket.last
    ws2.ready()
    ws2.drop()

    await expect(call).rejects.toMatchObject({ code: 'connection_lost', retryable: false })
    rpc.close()
  })

  it('is rejected at the timeout if a response never arrives (even with a fine socket)', async () => {
    const rpc = makeClient({ callTimeoutMs: 5000 })
    rpc.connect()
    FakeWebSocket.last.ready()

    const call = rpc.call('sessions.list', {})
    const assertion = expect(call).rejects.toMatchObject({ code: 'timeout', retryable: true, sent: true })
    await vi.advanceTimersByTimeAsync(5001)
    await assertion

    FakeWebSocket.last.receive({ kind: 'res', id: lastRpcId(FakeWebSocket.last), ok: true, result: [] })
    rpc.close()
  })

  it('an answer to a mail that cannot be sent is given up after 30 s and never sent; one that is sent has 180 s from then (#3164)', async () => {
    const rpc = makeClient()
    rpc.connect()
    const early = rpc.call('mail.answer', { id: 'm1', text: 'Use 8080.' })
    const givenUp = expect(early).rejects.toMatchObject({ code: 'timeout', sent: false })
    await vi.advanceTimersByTimeAsync(20_000)
    const late = rpc.call('mail.answer', { id: 'm2', text: 'Use 9090.' })
    let ended = false
    const unanswered = expect(late.finally(() => (ended = true))).rejects.toMatchObject({ code: 'timeout', sent: true })
    await vi.advanceTimersByTimeAsync(10_000)
    await givenUp
    const ws = FakeWebSocket.last
    ws.ready()
    expect(ws.sent.filter((s) => s.includes('mail.answer')).map((s) => (JSON.parse(s) as { params: { id: string } }).params.id)).toEqual(['m2'])
    await vi.advanceTimersByTimeAsync(179_999)
    expect(ended).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await unanswered
    rpc.close()
  })

  it('the timeout also cleans up a call stuck in the queue — pending and queue do not grow without bound', async () => {
    const rpc = makeClient({ callTimeoutMs: 5000 })
    rpc.connect()
    FakeWebSocket.last.ready()
    FakeWebSocket.last.drop()

    const call = rpc.call('sessions.list', {})
    const assertion = expect(call).rejects.toMatchObject({ code: 'timeout', sent: false })
    await vi.advanceTimersByTimeAsync(5001)
    await assertion

    await vi.advanceTimersByTimeAsync(10_000)
    const ws = FakeWebSocket.last
    ws.ready()
    expect(ws.sent.filter((s) => (JSON.parse(s) as { kind: string }).kind === 'rpc')).toHaveLength(0)
    rpc.close()
  })

  it('updateEndpoint (a host restart) also rejects the in-flight call sent to the old host', async () => {
    const rpc = makeClient()
    rpc.connect()
    FakeWebSocket.last.ready()

    const call = rpc.call('sessions.list', {})
    rpc.updateEndpoint('ws://127.0.0.1:2/', 't2')

    await expect(call).rejects.toMatchObject({ code: 'connection_lost', retryable: false })
    rpc.close()
  })
})

describe('RpcClient — a host reported down', () => {
  it('is not dialed again until the next endpoint, which is dialed at once', async () => {
    const rpc = makeClient()
    const states: string[] = []
    rpc.connect()
    FakeWebSocket.last.ready()
    rpc.onConnectionChange((s) => states.push(s))
    const dials = FakeWebSocket.instances.length

    FakeWebSocket.last.drop()
    rpc.waitForEndpoint()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(FakeWebSocket.instances).toHaveLength(dials)
    expect(states).toEqual(['disconnected'])

    rpc.updateEndpoint('ws://127.0.0.1:2/', 't2')
    expect(FakeWebSocket.instances).toHaveLength(dials + 1)
    FakeWebSocket.last.ready()
    expect(JSON.parse(FakeWebSocket.last.sent[0]!)).toMatchObject({ kind: 'hello', token: 't2' })
    expect(states).toEqual(['disconnected', 'connecting', 'connected', 'resync_required'])

    FakeWebSocket.last.drop()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(FakeWebSocket.instances, 'a later drop is dialed again by itself').toHaveLength(dials + 2)
    rpc.close()
  })

  it('told before the socket drops, or while one is still being dialed, it stops there too', async () => {
    const rpc = makeClient()
    const states: string[] = []
    rpc.connect()
    FakeWebSocket.last.ready()
    rpc.waitForEndpoint()
    const greeted = FakeWebSocket.instances.length
    FakeWebSocket.last.drop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(FakeWebSocket.instances).toHaveLength(greeted)

    rpc.updateEndpoint('ws://127.0.0.1:2/', 't2')
    const dialing = FakeWebSocket.last
    rpc.onConnectionChange((s) => states.push(s))
    rpc.waitForEndpoint()
    expect(states).toEqual(['disconnected'])
    dialing.open()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(dialing.sent).toEqual([])
    expect(FakeWebSocket.last).toBe(dialing)
    rpc.close()
  })

  it('the same host named again: a live socket is kept, a lost one is dialed', async () => {
    const rpc = makeClient()
    rpc.connect()
    FakeWebSocket.last.ready()
    const live = FakeWebSocket.last
    rpc.waitForEndpoint()
    rpc.updateEndpoint('ws://127.0.0.1:1/', 't')
    expect(FakeWebSocket.last).toBe(live)
    expect(rpc.connectionState).toBe('connected')

    rpc.waitForEndpoint()
    live.drop()
    rpc.updateEndpoint('ws://127.0.0.1:1/', 't')
    expect(FakeWebSocket.last).not.toBe(live)
    rpc.close()
  })
})

describe('RpcClient — budget for a call ending in a revival (#164)', () => {
  const RESUMING = [
    'agents.updateSettings',
    'agents.resolveMcpProposal',
    'agents.resolveSkillProposal',
    'agents.deleteAssistantSkill',
  ] as const

  it.each(RESUMING)('%s is not cut off at 30 seconds, but is cut off at 180', async (method) => {
    const rpc = makeClient()
    rpc.connect()
    FakeWebSocket.last.ready()
    let settled = false
    const call = (rpc.call as (m: string, p: unknown) => Promise<unknown>)(method, {})
    const assertion = expect(call.finally(() => (settled = true))).rejects.toMatchObject({ code: 'timeout' })

    await vi.advanceTimersByTimeAsync(30_001)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(150_000)
    await assertion
    rpc.close()
  })
})

describe('RpcClient — budget for a git write', () => {
  it.each(['git.stage', 'git.commit', 'git.checkout', 'git.push'])('%s waits past the host\'s 10 minutes, and is cut at 11', async (method) => {
    const rpc = makeClient()
    rpc.connect()
    FakeWebSocket.last.ready()
    let settled = false
    const call = (rpc.call as (m: string, p: unknown) => Promise<unknown>)(method, {})
    const assertion = expect(call.finally(() => (settled = true))).rejects.toMatchObject({ code: 'timeout' })

    await vi.advanceTimersByTimeAsync(10 * 60_000 + 1)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    await assertion
    rpc.close()
  })
})

describe('RpcClient — the starting point for replay (#173)', () => {
  const ev = (seq: number) => ({
    kind: 'event',
    seq,
    event: { type: 'message_delta', sessionId: 's1', role: 'assistant', text: `e${seq}` },
  })
  const hellos = (ws: FakeWebSocket) =>
    ws.sent.map((s) => JSON.parse(s) as { kind: string; afterSeq?: number }).filter((f) => f.kind === 'hello')

  function connected() {
    const rpc = makeClient()
    const got: string[] = []
    const conn: string[] = []
    rpc.onEvent((e) => got.push((e as { text: string }).text))
    rpc.onConnectionChange((s) => conn.push(s))
    rpc.connect()
    FakeWebSocket.last.open()
    return { rpc, got, conn }
  }

  it('does not pass through old events replayed by a first-met host, and passes through starting after them', () => {
    const { rpc, got, conn } = connected()
    const ws = FakeWebSocket.last
    expect(hellos(ws)[0]!.afterSeq).toBeUndefined()
    ws.receive({ kind: 'hello_ok', protocolVersion: 1, resyncRequired: false, currentSeq: 3 })
    for (const n of [1, 2, 3, 4]) ws.receive(ev(n))
    expect(got).toEqual(['e4'])
    expect(conn).not.toContain('resync_required')

    ws.drop()
    vi.advanceTimersByTime(1000)
    const ws2 = FakeWebSocket.last
    ws2.open()
    expect(hellos(ws2)[0]!.afterSeq).toBe(4)
    ws2.receive({ kind: 'hello_ok', protocolVersion: 1, resyncRequired: false, currentSeq: 5 })
    ws2.receive(ev(5))
    expect(got).toEqual(['e4', 'e5'])
    rpc.close()
  })

  it('if the host comes back up on the same address with a smaller number, announces a resync and settles on the new number', () => {
    const { rpc, got, conn } = connected()
    const ws = FakeWebSocket.last
    ws.receive({ kind: 'hello_ok', protocolVersion: 1, resyncRequired: false, currentSeq: 0 })
    for (let n = 1; n <= 50; n++) ws.receive(ev(n))

    ws.drop()
    vi.advanceTimersByTime(1000)
    const ws2 = FakeWebSocket.last
    ws2.open()
    expect(hellos(ws2)[0]!.afterSeq).toBe(50)
    ws2.receive({ kind: 'hello_ok', protocolVersion: 1, resyncRequired: false, currentSeq: 3 })
    expect(conn.filter((s) => s === 'resync_required')).toHaveLength(1)
    ws2.receive(ev(4))
    expect(got[got.length - 1]).toBe('e4')

    ws2.drop()
    vi.advanceTimersByTime(1000)
    const ws3 = FakeWebSocket.last
    ws3.open()
    expect(hellos(ws3)[0]!.afterSeq).toBe(4)
    rpc.close()
  })

  it('a first meeting after switching to a new host does not pass through replay, but does announce that the screen must re-read what it is holding', () => {
    const { rpc, got, conn } = connected()
    FakeWebSocket.last.receive({ kind: 'hello_ok', protocolVersion: 1, resyncRequired: false, currentSeq: 0 })
    rpc.updateEndpoint('ws://127.0.0.1:2/', 't2')
    const ws2 = FakeWebSocket.last
    ws2.open()
    ws2.receive({ kind: 'hello_ok', protocolVersion: 1, resyncRequired: false, currentSeq: 2 })
    ws2.receive(ev(1))
    ws2.receive(ev(2))
    expect(got).toEqual([])
    expect(conn).toContain('resync_required')
    rpc.close()
  })
})

describe('RpcClient — what the window says it shows (#1405)', () => {
  it("says in its hello that it shows host requests, so a host raises a limited caller's card for it", () => {
    const rpc = makeClient()
    rpc.connect()
    const ws = FakeWebSocket.last
    ws.open()
    const hello = JSON.parse(ws.sent[0]!) as { kind: string; shows?: string[] }
    expect(hello).toMatchObject({ kind: 'hello', shows: expect.arrayContaining(['host_requests']) })
  })
})

describe('RpcClient — authenticated readiness (#82)', () => {
  const rpcFrames = (ws: FakeWebSocket) => ws.sent.map((s) => JSON.parse(s) as { kind: string; id?: string }).filter((f) => f.kind === 'rpc')

  it('sends no call and does not report connected until the host says hello_ok', async () => {
    const rpc = makeClient()
    const states: string[] = []
    rpc.onConnectionChange((s) => states.push(s))
    rpc.connect()
    const queued = rpc.call('sessions.list', {})
    const ws = FakeWebSocket.last
    ws.open()
    const whileConnecting = rpc.call('projects.list', {})
    expect(ws.sent.map((s) => (JSON.parse(s) as { kind: string }).kind)).toEqual(['hello'])
    expect(states).toEqual(['connecting'])
    expect(rpc.connectionState).toBe('connecting')

    ws.receive({ kind: 'hello_ok', protocolVersion: 1, resyncRequired: false, currentSeq: 0, streamEpoch: 'epoch-a' })
    expect(states).toEqual(['connecting', 'connected'])
    expect(rpcFrames(ws).map((f) => f.id)).toEqual(['1', '2'])
    ws.receive({ kind: 'res', id: '1', ok: true, result: [] })
    ws.receive({ kind: 'res', id: '2', ok: true, result: [] })
    await expect(Promise.all([queued, whileConnecting])).resolves.toEqual([[], []])
    rpc.close()
  })

  it('a handshake the host refuses leaves queued calls unsent and alive, not reported as maybe-delivered', async () => {
    const rpc = makeClient()
    rpc.connect()
    let settled = false
    const call = rpc.call('sessions.rename', { sessionId: 's', name: 'n' }).finally(() => (settled = true))
    const ws = FakeWebSocket.last
    ws.open()
    ws.drop()
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
    expect(rpcFrames(ws)).toEqual([])

    await vi.advanceTimersByTimeAsync(1000)
    const ws2 = FakeWebSocket.last
    ws2.ready()
    ws2.receive({ kind: 'res', id: lastRpcId(ws2), ok: true, result: { ok: true } })
    await expect(call).resolves.toEqual({ ok: true })
    rpc.close()
  })

  it('drops a socket whose hello_ok never comes, ignores what it sends meanwhile, and retries', async () => {
    const rpc = makeClient({ handshakeTimeoutMs: 100 })
    const events: unknown[] = []
    const states: string[] = []
    rpc.onEvent((e) => events.push(e))
    rpc.onConnectionChange((s) => states.push(s))
    rpc.connect()
    const ws = FakeWebSocket.last
    ws.open()
    ws.receive({ kind: 'event', seq: 1, event: { type: 'turn_complete', sessionId: 's' } })
    expect(events).toEqual([])
    await vi.advanceTimersByTimeAsync(100)
    expect(ws.readyState).toBe(3)
    expect(states).toEqual(['connecting', 'disconnected'])
    await vi.advanceTimersByTimeAsync(200)
    expect(FakeWebSocket.last).not.toBe(ws)
    rpc.close()
  })
})

describe('RpcClient — host lifetime and duplicates (#82)', () => {
  const ev = (seq: number) => ({ kind: 'event', seq, event: { type: 'message_delta', sessionId: 's1', role: 'assistant', text: `e${seq}` } })
  const hello = (ws: FakeWebSocket) => JSON.parse(ws.sent[0]!) as { afterSeq?: number; streamEpoch?: string }

  function client() {
    const rpc = makeClient()
    const got: string[] = []
    const conn: string[] = []
    rpc.onEvent((e) => got.push((e as { text: string }).text))
    rpc.onConnectionChange((s) => conn.push(s))
    rpc.connect()
    return { rpc, got, conn }
  }

  it('hands each seq on once, whatever repeats arrive', () => {
    const { rpc, got } = client()
    const ws = FakeWebSocket.last
    ws.ready()
    for (const n of [1, 2, 2, 1, 3, 3]) ws.receive(ev(n))
    expect(got).toEqual(['e1', 'e2', 'e3'])
    rpc.close()
  })

  it("hands each event on with the host's name for it, its lifetime and number, which every window of the host shares (#2168)", () => {
    const rpc = makeClient()
    const ids: (string | undefined)[] = []
    rpc.onEvent((_e, id) => ids.push(id))
    rpc.connect()
    FakeWebSocket.last.ready({ streamEpoch: 'epoch-a' })
    FakeWebSocket.last.receive(ev(4))
    expect(ids).toEqual(['epoch-a:4'])
    rpc.close()
  })

  it('reconnects with its cursor and the lifetime that issued it', async () => {
    const { rpc } = client()
    FakeWebSocket.last.ready({ streamEpoch: 'epoch-a' })
    FakeWebSocket.last.receive(ev(1))
    FakeWebSocket.last.receive(ev(2))
    FakeWebSocket.last.drop()
    await vi.advanceTimersByTimeAsync(1000)
    FakeWebSocket.last.open()
    expect(hello(FakeWebSocket.last)).toMatchObject({ afterSeq: 2, streamEpoch: 'epoch-a' })
    rpc.close()
  })

  it('a hello_ok from another lifetime is a resync, even when its numbers are ahead of the cursor', async () => {
    const { rpc, got, conn } = client()
    FakeWebSocket.last.ready({ streamEpoch: 'epoch-a' })
    for (const n of [1, 2, 3]) FakeWebSocket.last.receive(ev(n))
    FakeWebSocket.last.drop()
    await vi.advanceTimersByTimeAsync(1000)
    const ws = FakeWebSocket.last
    ws.open()
    ws.receive({ kind: 'hello_ok', protocolVersion: 1, resyncRequired: false, currentSeq: 5, streamEpoch: 'epoch-b' })
    expect(conn.slice(-2)).toEqual(['connected', 'resync_required'])
    ws.receive(ev(4))
    ws.receive(ev(5))
    ws.receive(ev(6))
    expect(got).toEqual(['e1', 'e2', 'e3', 'e6'])
    ws.drop()
    await vi.advanceTimersByTimeAsync(1000)
    FakeWebSocket.last.open()
    expect(hello(FakeWebSocket.last)).toMatchObject({ afterSeq: 6, streamEpoch: 'epoch-b' })
    rpc.close()
  })

  it('a resync the host asks for moves the cursor to its watermark, so the next reconnect does not ask again', async () => {
    const { rpc, got, conn } = client()
    FakeWebSocket.last.ready({ streamEpoch: 'epoch-a' })
    FakeWebSocket.last.receive(ev(1))
    FakeWebSocket.last.drop()
    await vi.advanceTimersByTimeAsync(1000)
    const ws = FakeWebSocket.last
    ws.open()
    ws.receive({ kind: 'hello_ok', protocolVersion: 1, resyncRequired: true, currentSeq: 900, streamEpoch: 'epoch-a' })
    expect(conn).toContain('resync_required')
    ws.receive(ev(901))
    expect(got).toEqual(['e1', 'e901'])
    ws.drop()
    await vi.advanceTimersByTimeAsync(1000)
    FakeWebSocket.last.open()
    expect(hello(FakeWebSocket.last)).toMatchObject({ afterSeq: 901, streamEpoch: 'epoch-a' })
    rpc.close()
  })
})

function outcomeOf(p: Promise<unknown>): { value: unknown } {
  const o: { value: unknown } = { value: 'pending' }
  p.then(
    (v) => (o.value = v),
    (e) => (o.value = e),
  )
  return o
}

describe('RpcClient — bounded pending work (#82)', () => {
  it('refuses a call over the pending cap before it is queued, and never sends it later', async () => {
    const rpc = makeClient({ maxPendingCalls: 2 })
    rpc.connect()
    const a = rpc.call('sessions.list', {})
    const b = rpc.call('sessions.list', {})
    const third = outcomeOf(rpc.call('sessions.list', {}))
    await vi.advanceTimersByTimeAsync(0)
    expect(third.value).toMatchObject({ code: 'overloaded', retryable: true })
    const ws = FakeWebSocket.last
    ws.ready()
    const ids = ws.sent.map((s) => JSON.parse(s) as { kind: string; id?: string }).filter((f) => f.kind === 'rpc').map((f) => f.id)
    expect(ids).toEqual(['1', '2'])
    ws.receive({ kind: 'res', id: '1', ok: true, result: [] })
    ws.receive({ kind: 'res', id: '2', ok: true, result: [] })
    await Promise.all([a, b])
    const c = rpc.call('sessions.list', {})
    ws.receive({ kind: 'res', id: lastRpcId(ws), ok: true, result: [] })
    await expect(c).resolves.toEqual([])
    rpc.close()
  })

  it('refuses unsent frames over the byte cap while the host is away', async () => {
    const rpc = makeClient({ maxQueuedBytes: 200 })
    rpc.connect()
    const small = rpc.call('sessions.list', {})
    const big = outcomeOf(rpc.call('sessions.rename', { sessionId: 's', name: 'x'.repeat(300) }))
    await vi.advanceTimersByTimeAsync(0)
    expect(big.value).toMatchObject({ code: 'overloaded', retryable: true })
    FakeWebSocket.last.ready()
    expect(FakeWebSocket.last.sent.filter((s) => s.includes('sessions.rename'))).toEqual([])
    FakeWebSocket.last.receive({ kind: 'res', id: '1', ok: true, result: [] })
    await expect(small).resolves.toEqual([])
    rpc.close()
  })
})

describe('RpcClient — unknown outcomes are never replayed (#82, #173)', () => {
  it('a call that went out and lost its answer is rejected and is not sent again after reconnecting', async () => {
    const rpc = makeClient()
    rpc.connect()
    FakeWebSocket.last.ready()
    const call = outcomeOf(rpc.call('sessions.rename', { sessionId: 's', name: 'new' }))
    FakeWebSocket.last.drop()
    await vi.advanceTimersByTimeAsync(1000)
    expect(call.value).toMatchObject({ code: 'connection_lost', retryable: false })
    const ws = FakeWebSocket.last
    ws.ready()
    expect(ws.sent.map((s) => (JSON.parse(s) as { kind: string }).kind)).toEqual(['hello'])
    rpc.close()
  })
})

describe('RpcClient — deterministic close (#82)', () => {
  it('close() leaves no timer behind, even with a reconnect pending', async () => {
    const rpc = makeClient()
    rpc.connect()
    FakeWebSocket.last.ready()
    FakeWebSocket.last.drop()
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    rpc.close()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(FakeWebSocket.instances).toHaveLength(1)
  })

  it('a call after close() fails at once instead of waiting out its timeout', async () => {
    const rpc = makeClient()
    rpc.connect()
    rpc.close()
    await expect(rpc.call('sessions.list', {})).rejects.toMatchObject({ code: 'connection_closed' })
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('RpcClient — a subscriber that throws', () => {
  const ev = (seq: number) => ({ kind: 'event', seq, event: { type: 'message_delta', sessionId: 's1', role: 'assistant', text: `e${seq}` } })

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('every other event subscriber still gets the event, and later events keep coming', () => {
    const rpc = makeClient()
    const got: string[] = []
    rpc.onEvent(() => {
      throw new Error('a broken screen')
    })
    rpc.onEvent((e) => got.push((e as { text: string }).text))
    rpc.connect()
    FakeWebSocket.last.ready()
    FakeWebSocket.last.receive(ev(1))
    FakeWebSocket.last.receive(ev(2))
    expect(got).toEqual(['e1', 'e2'])
    rpc.close()
  })

  it('every other terminal subscriber still gets the output', () => {
    const rpc = makeClient()
    const out: string[] = []
    rpc.onTerminalOutput(() => {
      throw new Error('a broken terminal view')
    })
    rpc.onTerminalOutput((e) => out.push(e.data))
    rpc.connect()
    FakeWebSocket.last.ready()
    FakeWebSocket.last.receive({ kind: 'term', terminalId: 't1', data: 'ls' })
    expect(out).toEqual(['ls'])
    rpc.close()
  })

  it('a connection listener that throws on the drop does not stop the reconnect', async () => {
    const rpc = makeClient()
    rpc.onConnectionChange((s) => {
      if (s === 'disconnected') throw new Error('a broken banner')
    })
    rpc.connect()
    FakeWebSocket.last.ready()
    FakeWebSocket.last.drop()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(FakeWebSocket.instances).toHaveLength(2)
    FakeWebSocket.last.ready()
    expect(rpc.connectionState).toBe('connected')
    rpc.close()
  })

  it('a connection listener that throws on connecting does not stop the socket from opening', async () => {
    const rpc = makeClient()
    const heard: string[] = []
    rpc.onConnectionChange((s) => {
      if (s === 'connecting') throw new Error('a broken banner')
    })
    rpc.onConnectionChange((s) => heard.push(s))
    rpc.connect()
    expect(FakeWebSocket.instances).toHaveLength(1)
    FakeWebSocket.last.ready()
    expect(heard).toEqual(['connecting', 'connected'])
    rpc.close()
  })
})

describe('RpcClient — an answer that cannot be read', () => {
  it('rejects the call instead of leaving it waiting forever', async () => {
    const rpc = makeClient()
    rpc.connect()
    const ws = FakeWebSocket.last
    ws.ready()
    const call = rpc.call('sessions.list', {})
    resultFault.next = new RangeError('Maximum call stack size exceeded')
    expect(() => ws.receive({ kind: 'res', id: lastRpcId(ws), ok: true, result: [] })).not.toThrow()
    await expect(call).rejects.toMatchObject({ code: 'internal', message: expect.stringContaining('sessions.list') })
    expect(vi.getTimerCount()).toBe(0)
    rpc.close()
  })
})


describe('view reads versus calls with side effects during a swap', () => {
  it.each([
    ['miniapps.viewFrame', { appId: 'notes', projectId: null, instanceId: 'view', hostOrigin: 'http://localhost' }, true],
    ['miniapps.inlineReopen', { sessionId: 's', callId: 'c' }, true],
    ['miniapps.recoverView', { appId: 'notes', projectId: null, openKey: 'aabbccdd-1234-4567-8123-aabbccddeeff' }, true],
    ['miniapps.holdViews', { instanceIds: ['view'] as string[] }, true],
    ['miniapps.inlineViews', { sessionId: 's' }, true],
    ['miniapps.openView', { appId: 'notes', projectId: null, openKey: 'aabbccdd-1234-4567-8123-aabbccddeeff' }, true],
    ['miniapps.openView', { appId: 'notes', projectId: null }, false],
    ['miniapps.invoke', { appId: 'notes', name: 'save', args: {} }, false],
  ] as const)('%s reports uncertainty only for a call with side effects (%j)', async (method, params, safe) => {
    const rpc = makeClient()
    rpc.connect()
    FakeWebSocket.last.ready()
    const response = rpc.call(method, params)
    const failure = expect(response).rejects.toThrow(safe ? 'while opening this mini app screen' : 'may or may not')
    FakeWebSocket.last.drop()
    await failure
    rpc.close()
  })
})

describe('RpcClient — received events go out once per frame (#2792)', () => {
  const ev = (seq: number) => ({ kind: 'event', seq, event: { type: 'message_delta', sessionId: 's1', role: 'assistant', text: `e${seq}` } })

  function client() {
    const f = frames()
    const rpc = makeClient({ nextFrame: f.nextFrame })
    const log: string[] = []
    rpc.onEvent((e) => log.push((e as { text: string }).text))
    rpc.onConnectionChange((s) => log.push(s))
    rpc.connect()
    FakeWebSocket.last.ready()
    log.length = 0
    return { rpc, log, ws: FakeWebSocket.last, next: f.next }
  }

  it('holds what arrives until the frame, then hands it all on in order', () => {
    const { rpc, log, ws, next } = client()
    for (const n of [1, 2, 3]) ws.receive(ev(n))
    expect(log).toEqual([])
    next()
    expect(log).toEqual(['e1', 'e2', 'e3'])
    ws.receive(ev(4))
    next()
    expect(log).toEqual(['e1', 'e2', 'e3', 'e4'])
    rpc.close()
  })

  it('hands on the events before an answer that came after them, so no answer is read ahead of its events', async () => {
    const { rpc, log, ws } = client()
    const call = rpc.call('sessions.list', {}).then(() => log.push('answer'))
    ws.receive(ev(1))
    ws.receive(ev(2))
    expect(log).toEqual([])
    ws.receive({ kind: 'res', id: lastRpcId(ws), ok: true, result: [] })
    expect(log).toEqual(['e1', 'e2'])
    await call
    expect(log).toEqual(['e1', 'e2', 'answer'])
    rpc.close()
  })

  it('hands on the events before an unreadable answer, a lost socket and a close', () => {
    const { rpc, log, ws } = client()
    const call = rpc.call('sessions.list', {}).catch(() => {})
    ws.receive(ev(1))
    expect(log).toEqual([])
    ws.receive({ kind: 'res', id: lastRpcId(ws), ok: 'not a boolean' })
    expect(log).toEqual(['e1'])
    ws.receive(ev(2))
    expect(log).toEqual(['e1'])
    ws.drop()
    expect(log).toEqual(['e1', 'e2', 'disconnected'])
    void call
    rpc.close()

    const second = client()
    second.ws.receive(ev(1))
    expect(second.log).toEqual([])
    second.rpc.close()
    expect(second.log).toEqual(['e1'])
  })

  it('a call made on hearing the events a lost socket held waits for the reconnect, rather than failing as maybe sent', async () => {
    const { rpc, ws } = client()
    const calls: Promise<unknown>[] = []
    rpc.onEvent(() => void calls.push(rpc.call('sessions.list', {})))
    ws.receive(ev(1))
    ws.drop()
    expect(calls).toHaveLength(1)
    const outcome = calls[0]!.then(() => 'answered', (e: { code?: string }) => e.code)
    await vi.advanceTimersByTimeAsync(1000)
    const next = FakeWebSocket.last
    expect(next).not.toBe(ws)
    next.ready()
    next.receive({ kind: 'res', id: lastRpcId(next), ok: true, result: [] })
    await expect(outcome).resolves.toBe('answered')
    rpc.close()
  })

  it("a new endpoint hands on the old host's held events first, and a call made on hearing them goes to the new host", async () => {
    const { rpc, log, ws } = client()
    const calls: Promise<unknown>[] = []
    rpc.onEvent(() => void calls.push(rpc.call('sessions.list', {})))
    ws.receive(ev(1))
    expect(log).toEqual([])
    rpc.updateEndpoint('ws://127.0.0.1:2/', 't2')
    expect(log).toEqual(['e1', 'connecting'])
    const next = FakeWebSocket.last
    expect(next).not.toBe(ws)
    next.ready()
    next.receive({ kind: 'res', id: lastRpcId(next), ok: true, result: [] })
    await expect(calls[0]).resolves.toEqual([])
    rpc.close()
  })

  it('a hidden window hands each event on at once, and one turning hidden hands on what waits', () => {
    const page = new EventTarget() as EventTarget & { visibilityState: string }
    page.visibilityState = 'visible'
    vi.stubGlobal('document', page)
    try {
      const rpc = makeClient({ nextFrame: undefined })
      const got: string[] = []
      rpc.onEvent((e) => got.push((e as { text: string }).text))
      rpc.connect()
      FakeWebSocket.last.ready()
      FakeWebSocket.last.receive(ev(1))
      expect(got).toEqual([])
      page.visibilityState = 'hidden'
      page.dispatchEvent(new Event('visibilitychange'))
      expect(got).toEqual(['e1'])
      FakeWebSocket.last.receive(ev(2))
      expect(got).toEqual(['e1', 'e2'])
      rpc.close()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('lets terminal output through without handing on what waits', () => {
    const { rpc, log, ws, next } = client()
    const output: string[] = []
    rpc.onTerminalOutput((t) => output.push(t.data))
    ws.receive(ev(1))
    ws.receive({ kind: 'term', terminalId: 't1', data: 'ls' })
    expect(output).toEqual(['ls'])
    expect(log).toEqual([])
    next()
    expect(log).toEqual(['e1'])
    rpc.close()
  })
})

describe('RpcClient — the mini app names beside the app names (#2868)', () => {
  const calls = (ws: FakeWebSocket) => ws.sent.map((s) => JSON.parse(s) as { kind: string; method?: string }).filter((f) => f.kind === 'rpc').map((f) => f.method)

  it('calls a host by the names it knows, also for calls that waited while an older host took its place', async () => {
    const rpc = makeClient()
    rpc.connect()
    const newer = FakeWebSocket.last
    newer.ready({ miniappNames: true })
    void rpc.call('miniapps.list', {}).catch(() => {})
    void rpc.call('sessions.list', {}).catch(() => {})
    expect(calls(newer)).toEqual(['miniapps.list', 'sessions.list'])

    newer.drop()
    const waited = rpc.call('miniapps.runs', { appId: 'notes', projectId: null })
    await vi.advanceTimersByTimeAsync(1000)
    const older = FakeWebSocket.last
    older.ready()
    expect(calls(older)).toEqual(['miniapps.runs'])
    older.receive({ kind: 'res', id: lastRpcId(older), ok: true, result: { runs: [] } })
    await expect(waited).resolves.toMatchObject({ runs: [] })
    rpc.close()
  })

  it('hands on one event for either name, and says in its hello that it knows the new ones', () => {
    const rpc = makeClient()
    const seen: unknown[] = []
    rpc.onEvent((e) => seen.push(e))
    rpc.connect()
    const ws = FakeWebSocket.last
    ws.ready({ miniappNames: true })
    expect(JSON.parse(ws.sent[0]!)).toMatchObject({ shows: ['host_requests', 'miniapp_names'] })
    ws.receive({ kind: 'event', seq: 1, event: { type: 'miniapps_changed' } })
    ws.receive({ kind: 'event', seq: 2, event: { type: 'miniapps_changed' } })
    expect(seen).toEqual([{ type: 'miniapps_changed' }, { type: 'miniapps_changed' }])
    rpc.close()
  })
})

describe.each([
  { method: 'secrets.save', secret: { sessionId: 's1', file: 'ab'.repeat(16), value: 'marker-value-3014' }, takes: 'takesSecrets', other: 'takesSignInKey', result: { path: '/s/1' } },
  { method: 'agents.signInWithKey', secret: { tool: 'codex', key: 'marker-value-3014' }, takes: 'takesSignInKey', other: 'takesSecrets', result: { state: 'ready', install: 'terminal', signIn: 'terminal' } },
] as const)('a secret for the host: $method (#3014, #3104)', ({ method, secret, takes, other, result }) => {
  const MARKER = 'marker-value-3014'
  const everSent = () => FakeWebSocket.instances.flatMap((ws) => ws.sent).join('\n')

  it('goes to a host that takes one', async () => {
    const rpc = makeClient()
    rpc.connect()
    const ws = FakeWebSocket.last
    ws.ready({ [takes]: true })
    const saved = rpc.call(method, secret)
    ws.receive({ kind: 'res', id: lastRpcId(ws), ok: true, result })
    await expect(saved).resolves.toEqual(result)
    rpc.close()
  })

  it('never waits for a host that is away, and never reaches an older one: each refusal says so, and nothing goes later', async () => {
    FakeWebSocket.instances = []
    const rpc = makeClient()
    rpc.connect()
    const refused = async (says: RegExp) => {
      const why = await rpc.call(method, secret).then(() => null, (e: unknown) => e)
      expect(String(why)).toMatch(says)
      expect(JSON.stringify(why) + String(why)).not.toContain(MARKER)
    }
    await refused(/not connected right now.*Nothing was sent/)
    FakeWebSocket.last.ready({ [takes]: true })
    FakeWebSocket.last.drop()
    await refused(/not connected right now/)
    await vi.advanceTimersByTimeAsync(1000)
    FakeWebSocket.last.ready({ [other]: true })
    await refused(/older than the window.*Nothing was sent/)
    expect(everSent()).not.toContain(method)
    expect(everSent()).not.toContain(MARKER)
    rpc.close()
  })
})
