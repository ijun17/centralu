import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import { createConnection, createServer } from 'node:net'
import { PROTOCOL_VERSION, SHOWS_MINIAPP_NAMES } from '@cc/protocol'
import { HostServer } from '../transport/server.js'
import { credentialProof, hostProof } from '../transport/host-proof.js'
import { LINK_AUTH_MARKER, newLinkKey } from '../transport/link-keys.js'
import { verifierOf } from '../lifecycle/serve-credentials.js'
import { authTo, hubEntry, proofFrame, takesHubKey, TOKEN } from './links-world.test-helpers.js'
import { MAX_INCOMING_CALLS, RemoteClient, type RemoteHello } from './remote-client.js'
import { eventually } from '../../../../tooling/test-timing.js'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

async function host(port = 0, build = { commit: 'abc1234', protocolVersion: PROTOCOL_VERSION, version: '0.1.0-beta.11' }) {
  const server = new HostServer({ rights: new Map(), port, token: TOKEN, fullCredentials: () => takesHubKey(), onRpc: async (method, params) => ({ method, params }), build })
  const p = await server.listen()
  cleanups.push(() => server.close())
  return { server, port: p }
}

function client(port: number, extra: Partial<ConstructorParameters<typeof RemoteClient>[0]> = {}) {
  const seen = { hellos: [] as RemoteHello[], events: [] as unknown[], terms: [] as unknown[], downs: [] as string[], downDetails: [] as string[], refusals: [] as unknown[], gaveUps: [] as string[] }
  const c = new RemoteClient(
    { url: `ws://127.0.0.1:${port}`, auth: authTo(port), maxBackoffMs: 100, ...extra },
    {
      hello: (h) => seen.hellos.push(h),
      event: (e) => seen.events.push(e),
      terminal: (f) => seen.terms.push(f),
      down: (r, d) => (seen.downs.push(r), seen.downDetails.push(d)),
      refused: (r) => seen.refusals.push(r),
      gaveUp: (_r, cause) => seen.gaveUps.push(cause),
    },
  )
  cleanups.push(() => c.close())
  return { c, seen }
}

const proves = (ws: WebSocket, raw: unknown, port: number): boolean => {
  const f = JSON.parse(String(raw)) as { kind?: string; nonce?: string }
  if (f.kind !== 'prove') return false
  ws.send(proofFrame(f.nonce, port))
  return true
}

const ev = (text: string) => ({ type: 'message_delta' as const, sessionId: 's1', role: 'assistant' as const, text })

function counted() {
  const opened = { n: 0 }
  class Counted extends WebSocket {
    constructor(...args: ConstructorParameters<typeof WebSocket>) {
      super(...args)
      opened.n++
    }
  }
  return { opened, Counted: Counted as unknown as typeof WebSocket }
}

async function retriesPassed(n: number) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>((r) => wss.once('listening', () => r()))
  cleanups.push(() => new Promise<void>((r) => wss.close(() => r())))
  wss.on('connection', (ws) => ws.close(1011))
  const { opened, Counted } = counted()
  const { c } = client((wss.address() as { port: number }).port, { WebSocketImpl: Counted })
  c.connect()
  await eventually(() => opened.n > n)
  c.close()
}

describe('the link client (#82)', () => {
  it('a first contact takes the host’s number as its start and drops the replay, reporting the remote’s build', async () => {
    const { server, port } = await host()
    server.broadcast(ev('old'))
    const { c, seen } = client(port)
    c.connect()
    await eventually(() => c.connected)
    expect(seen.hellos).toEqual([{ resync: true, newLifetime: true, protocolVersion: PROTOCOL_VERSION, build: expect.objectContaining({ version: '0.1.0-beta.11' }) }])
    server.broadcast(ev('new'))
    await eventually(() => seen.events.length > 0)
    expect(seen.events).toEqual([ev('new')])
  })

  it('a dropped socket reconnects with its cursor and gets what it missed, once', async () => {
    const { server, port } = await host()
    const { c, seen } = client(port)
    c.connect()
    await eventually(() => c.connected)
    server.broadcast(ev('a'))
    await eventually(() => seen.events.length === 1)
    for (const ws of (server as unknown as { clients: Set<{ terminate(): void }> }).clients) ws.terminate()
    await eventually(() => seen.downs.length === 1)
    server.broadcast(ev('b'))
    await eventually(() => seen.events.length === 2)
    expect(seen.events).toEqual([ev('a'), ev('b')])
    expect(seen.hellos.at(-1)).toMatchObject({ resync: false, newLifetime: false })
  })

  it('says in the log which side ended a dropped link, and with what code (#1784)', async () => {
    const { server, port } = await host()
    const { c, seen } = client(port)
    c.connect()
    await eventually(() => c.connected)
    for (const ws of (server as unknown as { clients: Set<{ terminate(): void }> }).clients) ws.terminate()
    await eventually(() => seen.downs.length === 1)
    expect(seen.downs[0]).toBe('closed (1006)')
    expect(seen.downDetails[0]).toMatch(/this side noticed first/)
    await eventually(() => c.connected)
    for (const ws of (server as unknown as { clients: Set<{ close(code: number, reason: string): void }> }).clients) ws.close(1001, 'going away')
    await eventually(() => seen.downs.length === 2)
    expect(seen.downs[1]).toBe('closed (1001)')
    expect(seen.downDetails[1]).toBe("the machine's host closed it first: 1001 going away")
  })

  it('a host reached at another address sends what was missed, and another host there is read from the start', async () => {
    const { server, port } = await host()
    const relay = createServer((c) => void c.pipe(createConnection(port, '127.0.0.1')).on('error', () => c.destroy()).pipe(c).on('error', () => c.destroy()))
    await new Promise<void>((r) => relay.listen(0, '127.0.0.1', () => r()))
    cleanups.push(() => new Promise<void>((r) => relay.close(() => r())))
    const { c, seen } = client(port)
    c.connect()
    await eventually(() => c.connected)
    server.broadcast(ev('a'))
    await eventually(() => seen.events.length === 1)
    c.updateEndpoint(`ws://127.0.0.1:${(relay.address() as { port: number }).port}`, authTo(port))
    server.broadcast(ev('b'))
    await eventually(() => c.connected)
    expect(seen.hellos.at(-1)).toMatchObject({ resync: false, newLifetime: false })
    await eventually(() => seen.events.length === 2)
    expect(seen.events).toEqual([ev('a'), ev('b')])

    const other = await host()
    for (const text of ['x', 'y', 'z']) other.server.broadcast(ev(text))
    c.updateEndpoint(`ws://127.0.0.1:${other.port}`, authTo(other.port))
    await eventually(() => c.connected)
    expect(seen.hellos.at(-1)).toMatchObject({ resync: true, newLifetime: true })
    other.server.broadcast(ev('c'))
    await eventually(() => seen.events.length === 3)
    expect(seen.events.at(-1)).toEqual(ev('c'))
  })

  it('a host restarted at the same address is a new lifetime: the hub has to read its snapshot again', async () => {
    const first = await host()
    const { c, seen } = client(first.port)
    c.connect()
    await eventually(() => c.connected)
    first.server.broadcast(ev('a'))
    await eventually(() => seen.events.length === 1)
    await first.server.close()
    await eventually(() => seen.downs.length === 1)
    await host(first.port)
    await eventually(() => seen.hellos.length === 2)
    expect(seen.hellos[1]).toMatchObject({ resync: true, newLifetime: true })
  })

  it('stops dialling after `redials` tries that reach no host, and says so once (#1143)', async () => {
    const first = await host()
    const { opened, Counted } = counted()
    const gaveUp: string[] = []
    const c = new RemoteClient({ url: `ws://127.0.0.1:${first.port}`, auth: authTo(first.port), maxBackoffMs: 20, redials: 2, WebSocketImpl: Counted }, { gaveUp: (r) => gaveUp.push(r) })
    cleanups.push(() => c.close())
    c.connect()
    await eventually(() => c.connected)
    await first.server.close()
    await eventually(() => gaveUp.length === 1)
    expect(opened.n).toBe(3)
    await new Promise((r) => setTimeout(r, 200))
    expect(opened.n).toBe(3)
    expect(gaveUp).toHaveLength(1)
  })

  it('redials a host swapped a few times in a minute, and stops at one that drops every hello at once (`stableMs`)', async () => {
    const first = await host()
    const hellos: number[] = []
    const swapGaveUp: string[] = []
    const swapped = new RemoteClient(
      { url: `ws://127.0.0.1:${first.port}`, auth: authTo(first.port), maxBackoffMs: 20, redials: 4, stableMs: 60_000 },
      { hello: () => hellos.push(Date.now()), gaveUp: (r) => swapGaveUp.push(r) },
    )
    cleanups.push(() => swapped.close())
    swapped.connect()
    await eventually(() => hellos.length === 1)
    let running = first.server
    for (const n of [2, 3, 4]) {
      await running.close()
      running = (await host(first.port)).server
      await eventually(() => hellos.length === n)
    }
    expect(swapGaveUp).toEqual([])

    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((r) => wss.once('listening', () => r()))
    cleanups.push(() => new Promise<void>((r) => wss.close(() => r())))
    const { port } = wss.address() as { port: number }
    wss.on('connection', (ws) => {
      ws.on('message', (d) => {
        if (proves(ws, d, port)) return
        ws.send(JSON.stringify({ kind: 'hello_ok', protocolVersion: PROTOCOL_VERSION, resyncRequired: false, currentSeq: 0, streamEpoch: 'e' }))
        ws.close(1011)
      })
    })
    const { opened, Counted } = counted()
    const gaveUp: string[] = []
    const c = new RemoteClient(
      { url: `ws://127.0.0.1:${port}`, auth: authTo(port), maxBackoffMs: 20, redials: 2, stableMs: 60_000, WebSocketImpl: Counted },
      { gaveUp: (r) => gaveUp.push(r) },
    )
    cleanups.push(() => c.close())
    c.connect()
    await eventually(() => gaveUp.length === 1)
    expect(opened.n).toBe(2)
    await new Promise((r) => setTimeout(r, 200))
    expect(opened.n).toBe(2)
  })

  it('says it is still trying while it dials, is connected or has a redial ahead, and not once it gave up, was refused or was closed (#3541)', async () => {
    const at: string[] = []
    const told = async (port: number, end: string) => {
      const c: RemoteClient = new RemoteClient(
        { url: `ws://127.0.0.1:${port}`, auth: authTo(port), maxBackoffMs: 20, redials: 2 },
        {
          hello: () => void at.push(`hello ${c.trying}`),
          down: () => void at.push(`down ${c.trying}`),
          gaveUp: () => void at.push(`gave up ${c.trying}`),
          refused: () => void at.push(`refused ${c.trying}`),
        },
      )
      cleanups.push(() => c.close())
      expect(c.trying).toBe(false)
      c.connect()
      expect(c.trying).toBe(true)
      await eventually(() => at.some((line) => line.startsWith(end)))
      return c
    }
    const first = await host()
    const lost = told(first.port, 'gave up')
    await eventually(() => at.length === 1)
    await first.server.close()
    await lost
    const second = await host()
    const refusing = told(second.port, 'refused')
    await eventually(() => at.length === 4)
    for (const ws of (second.server as unknown as { clients: Set<{ close(code: number, reason: string): void }> }).clients) ws.close(4001, 'credential withdrawn')
    const c = await refusing
    expect(at).toEqual(['hello true', 'down true', 'gave up false', 'hello true', 'refused false'])
    c.connect()
    c.close()
    expect(c.trying).toBe(false)
  })

  it('a client closed while it redials never says it gave up: the link closed it on purpose', async () => {
    const gone = await host()
    const { opened, Counted } = counted()
    const gaveUp: string[] = []
    const c = new RemoteClient({ url: `ws://127.0.0.1:${gone.port}`, auth: authTo(gone.port), maxBackoffMs: 20, redials: 3, WebSocketImpl: Counted }, { gaveUp: (r) => gaveUp.push(r) })
    cleanups.push(() => c.close())
    c.connect()
    await eventually(() => c.connected)
    await gone.server.close()
    await eventually(() => opened.n >= 2)
    c.close()
    await new Promise((r) => setTimeout(r, 200))
    expect(gaveUp).toEqual([])
  })

  it('a call fails at once while the link is down, instead of waiting for it', async () => {
    const { port } = await host()
    const { c } = client(port, { callTimeoutMs: 60_000 })
    const outcome = await Promise.race([
      c.call('sessions.list', {}).then(() => 'answered', (e: unknown) => e),
      new Promise((r) => setImmediate(() => r('still waiting'))),
    ])
    expect(outcome).toMatchObject({ retryable: true, message: expect.stringMatching(/not reachable/) })
  })

  it('waits for a call as long as the caller says, and for one that says nothing 200 s, or its own longer time (#2170)', async () => {
    const server = new HostServer({ rights: new Map(), port: 0, token: TOKEN, fullCredentials: () => takesHubKey(), onRpc: () => new Promise(() => {}) })
    const port = await server.listen()
    cleanups.push(() => server.close())
    const { c } = client(port)
    c.connect()
    await eventually(() => c.connected)
    vi.useFakeTimers()
    try {
      const outcome = (p: Promise<unknown>) => {
        const o = { ended: false, error: undefined as unknown }
        p.catch((e: unknown) => ((o.ended = true), (o.error = e)))
        return o
      }
      const own = outcome(c.call('git.commit', {}, 11 * 60_000))
      const short = outcome(c.call('sessions.list', {}, 30_000))
      const flat = outcome(c.call('host.readSession', {}))
      const start = outcome(c.call('agents.startForHub', {}))
      await vi.advanceTimersByTimeAsync(30_001)
      expect([short.ended, flat.ended, own.ended]).toEqual([true, false, false])
      expect(short.error).toMatchObject({ retryable: true, message: expect.stringMatching(/did not answer sessions.list in time/), data: { reason: 'no_answer', within: 30_000 } })
      await vi.advanceTimersByTimeAsync(170_000)
      expect([flat.ended, own.ended, start.ended]).toEqual([true, false, false])
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect([own.ended, start.ended]).toEqual([true, true])
    } finally {
      vi.useRealTimers()
    }
  })

  it('forwards a call and its answer, and a remote failure keeps its code, retry flag and data', async () => {
    const server = new HostServer({
      rights: new Map(),
      port: 0,
      token: TOKEN,
      fullCredentials: () => takesHubKey(),
      onRpc: async (method) => {
        if (method === 'fail') throw Object.assign(new Error('nope'), { code: 'session_not_found', data: { x: 1 } })
        return { ok: method }
      },
    })
    const port = await server.listen()
    cleanups.push(() => server.close())
    const { c } = client(port)
    c.connect()
    await eventually(() => c.connected)
    expect(await c.call('sessions.list', {})).toEqual({ ok: 'sessions.list' })
    await expect(c.call('fail', {})).rejects.toMatchObject({ code: 'session_not_found', message: 'nope', retryable: false, data: { x: 1 } })
  })

  it('reports a refused protocol, and a credential the host cannot read, and retries neither; a stale token, or any other close before the proof, is redialed (#2980)', async () => {
    const { port } = await host()
    const stale = counted()
    const wrong = client(port, { auth: authTo(port, 'stale'), redials: 2, maxBackoffMs: 20, WebSocketImpl: stale.Counted })
    wrong.c.connect()
    await eventually(() => wrong.seen.gaveUps.length === 1)
    expect(wrong.seen.gaveUps).toEqual(['unproven'])
    expect(stale.opened.n).toBe(3)
    wrong.c.close()

    const sockets = counted()
    const other = client(port, { protocolVersion: PROTOCOL_VERSION + 1, WebSocketImpl: sockets.Counted })
    other.c.connect()
    await eventually(() => other.seen.refusals.length === 1)
    expect(other.seen.refusals[0]).toMatchObject({
      code: 4002,
      error: { code: 'version_mismatch', data: { protocolVersion: PROTOCOL_VERSION, version: '0.1.0-beta.11' } },
    })
    const locked = new HostServer({ rights: new Map(), port: 0, token: TOKEN, onRpc: async () => null, fullCredentials: () => ({ full: [], open: [], unreadable: { code: 'EACCES', since: 1 } }) })
    const lockedPort = await locked.listen()
    cleanups.push(() => locked.close())
    const paired = client(lockedPort, { WebSocketImpl: sockets.Counted })
    paired.c.connect()
    await eventually(() => paired.seen.refusals.length === 1)
    expect(paired.seen.refusals[0]).toMatchObject({ code: 4001, reason: 'credential file unreadable' })
    await retriesPassed(2)
    expect(sockets.opened.n).toBe(2)
    expect(wrong.seen.refusals).toEqual([])
    expect(other.seen.refusals).toHaveLength(1)
    expect(paired.seen.refusals).toHaveLength(1)
    expect(paired.seen.gaveUps).toEqual([])

    const squatter = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((r) => squatter.once('listening', () => r()))
    cleanups.push(() => new Promise<void>((r) => squatter.close(() => r())))
    squatter.on('connection', (ws) => ws.on('message', () => ws.close(4001, 'credential withdrawn')))
    const fooled = counted()
    const unfooled = client((squatter.address() as { port: number }).port, { WebSocketImpl: fooled.Counted })
    unfooled.c.connect()
    await eventually(() => fooled.opened.n >= 2)
    expect(unfooled.seen.refusals).toEqual([])
    unfooled.c.close()
    expect(wrong.c.connected || other.c.connected || paired.c.connected).toBe(false)
  })

  it('without a handler, never answers a request from the remote: the reverse direction is off', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    cleanups.push(() => new Promise<void>((r) => wss.close(() => r())))
    await new Promise((r) => wss.once('listening', r))
    const { port } = wss.address() as { port: number }
    const fromHub: unknown[] = []
    wss.on('connection', (ws) => {
      ws.on('message', (d) => {
        if (proves(ws, d, port)) return
        const f = JSON.parse(String(d)) as { kind: string }
        fromHub.push(f)
        if (f.kind === 'hello') {
          ws.send(JSON.stringify({ kind: 'hello_ok', protocolVersion: PROTOCOL_VERSION, resyncRequired: false, currentSeq: 0, streamEpoch: 'e' }))
          ws.send(JSON.stringify({ kind: 'rpc', id: 'r1', method: 'fs.readFile', params: { projectId: 'p', path: '.ssh/id_ed25519' } }))
          ws.send(JSON.stringify({ kind: 'hello', token: 'x', protocolVersion: PROTOCOL_VERSION }))
          ws.send(JSON.stringify({ kind: 'event', seq: 1, event: ev('after') }))
        }
        if (f.kind === 'rpc') ws.send(JSON.stringify({ kind: 'res', id: (f as { id?: string }).id, ok: true, result: null }))
      })
    })
    const { c, seen } = client(port)
    c.connect()
    await eventually(() => c.connected)
    await eventually(() => seen.events.length > 0)
    await c.call('sessions.list', {})
    expect(fromHub).toEqual([expect.objectContaining({ kind: 'hello', shows: [SHOWS_MINIAPP_NAMES] }), expect.objectContaining({ kind: 'rpc', method: 'sessions.list' })])
    expect(seen.events).toEqual([ev('after')])
  })

  it('terminal output arrives with its exit', async () => {
    const { server, port } = await host()
    const { c, seen } = client(port)
    c.connect()
    await eventually(() => c.connected)
    server.pushTerminal({ terminalId: 'term-1', data: 'hi' })
    server.pushTerminal({ terminalId: 'term-1', exitCode: 0 })
    await eventually(() => seen.terms.length === 2)
    expect(seen.terms).toEqual([{ terminalId: 'term-1', data: 'hi' }, { terminalId: 'term-1', exitCode: 0 }])
  })
})

describe('calls from the remote host: the reverse direction (#550)', () => {
  async function linked(handler: (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>) {
    let hubClient = 0
    const server = new HostServer({
      rights: new Map(),
      port: 0,
      token: TOKEN,
      fullCredentials: () => takesHubKey(),
      onRpc: async (_m, _p, ctx) => {
        hubClient = ctx!.client
        return {}
      },
    })
    const port = await server.listen()
    cleanups.push(() => server.close())
    const c = new RemoteClient({ url: `ws://127.0.0.1:${port}`, auth: authTo(port), maxBackoffMs: 100 }, { call: handler })
    cleanups.push(() => c.close())
    c.connect()
    await eventually(() => c.connected)
    await c.call('anything', {})
    return { server, c, client: hubClient }
  }

  it('answers through the handler the link gave, a result and a refusal with its code', async () => {
    const seen: unknown[] = []
    const { server, client } = await linked(async (method, params) => {
      seen.push({ method, params })
      if (method === 'hub.projects') return { projects: [{ id: 'p1', name: 'cc' }] }
      throw Object.assign(new Error('Unknown method: fs.readFile'), { code: 'not_supported' })
    })
    await expect(server.call(client, 'hub.projects', { a: 1 })).resolves.toEqual({ projects: [{ id: 'p1', name: 'cc' }] })
    await expect(server.call(client, 'fs.readFile', {})).rejects.toThrow('Unknown method: fs.readFile')
    expect(seen).toEqual([{ method: 'hub.projects', params: { a: 1 } }, { method: 'fs.readFile', params: {} }])
  })

  it('aborts the handler when the host withdraws the call, and when the link closes', async () => {
    const aborted: string[] = []
    const started: string[] = []
    const { server, c, client } = await linked(
      (method, _p, signal) =>
        new Promise((_resolve, reject) => {
          started.push(method)
          signal.addEventListener('abort', () => {
            aborted.push(method)
            reject(new Error('aborted'))
          })
        }),
    )
    const ctl = new AbortController()
    const first = server.call(client, 'one', {}, { signal: ctl.signal })
    const second = server.call(client, 'two', {})
    await eventually(() => started.length === 2)
    ctl.abort()
    await expect(first).rejects.toThrow('cancelled')
    await eventually(() => aborted.includes('one'))
    expect(aborted).toEqual(['one'])
    c.close()
    await eventually(() => aborted.includes('two'))
    await expect(second).rejects.toThrow()
  })

  it(`refuses a call past ${MAX_INCOMING_CALLS} running at once instead of queueing it`, async () => {
    const release: (() => void)[] = []
    const { server, client } = await linked(() => new Promise((resolve) => release.push(() => resolve('done'))))
    const running = Array.from({ length: MAX_INCOMING_CALLS }, (_, i) => server.call(client, `m${i}`, {}))
    await eventually(() => release.length === MAX_INCOMING_CALLS)
    await expect(server.call(client, 'one-too-many', {})).rejects.toThrow('Too many calls at once')
    for (const r of release) r()
    await expect(Promise.all(running)).resolves.toHaveLength(MAX_INCOMING_CALLS)
  })
})

describe('a host asked to prove it holds its key (#838)', () => {
  async function squatter(answer: (frame: Record<string, unknown>) => unknown) {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((r) => wss.once('listening', () => r()))
    const got: string[] = []
    const conns: { closed: boolean }[] = []
    wss.on('connection', (ws) => {
      const conn = { closed: false }
      conns.push(conn)
      ws.on('close', () => (conn.closed = true))
      ws.on('message', (d) => {
        got.push(String(d))
        const reply = answer(JSON.parse(String(d)) as Record<string, unknown>)
        if (reply !== undefined) ws.send(JSON.stringify(reply))
      })
    })
    cleanups.push(() => new Promise<void>((r) => wss.close(() => r())))
    return { port: (wss.address() as { port: number }).port, got, conns }
  }

  it('the real host proves it, and the link comes up as before', async () => {
    const { port } = await host()
    const { c, seen } = client(port)
    c.connect()
    await eventually(() => c.connected)
    expect(seen.hellos).toHaveLength(1)
  })

  it('a program on the port that cannot prove it receives a nonce and the id of the key, never a hello', async () => {
    for (const answer of [
      () => undefined,
      (f: Record<string, unknown>) => ({ kind: 'proof', nonce: f.nonce, mac: 'x'.repeat(43) }),
      () => ({ kind: 'hello_ok', protocolVersion: PROTOCOL_VERSION, resyncRequired: false, currentSeq: 0 }),
    ]) {
      const s = await squatter(answer)
      const { c } = client(s.port, { handshakeTimeoutMs: 300 })
      c.connect()
      await eventually(() => s.conns[0]?.closed && s.got.length >= 2)
      expect(c.connected).toBe(false)
      for (const frame of s.got) expect(JSON.parse(frame)).toEqual({ kind: 'prove', nonce: expect.any(String), key: hubEntry().id })
      c.close()
    }
  })
})

describe('the key a link proves itself with', () => {
  it('a hello carries a signature good for this socket alone, and nothing that opens another', async () => {
    const { port, server } = await host()
    const said: string[] = []
    class Heard extends WebSocket {
      override send(data: string): void {
        said.push(data)
        super.send(data)
      }
    }
    const { c } = client(port, { WebSocketImpl: Heard })
    c.connect()
    await eventually(() => c.connected)
    for (const ws of (server as unknown as { clients: Set<{ terminate(): void }> }).clients) ws.terminate()
    await eventually(() => said.length >= 4 && c.connected)
    const [ask, hello, askAgain, helloAgain] = said.map((f) => JSON.parse(f) as { kind: string; key?: string; nonce?: string; token?: string; auth?: { key: string; sig: string } })
    expect(ask).toEqual({ kind: 'prove', nonce: expect.any(String), key: hubEntry().id })
    expect(hello).toMatchObject({ kind: 'hello', token: LINK_AUTH_MARKER, auth: { key: hubEntry().id, sig: expect.any(String) } })
    expect([askAgain!.kind, helloAgain!.kind]).toEqual(['prove', 'hello'])
    expect(askAgain!.nonce).not.toBe(ask!.nonce)
    expect(helloAgain!.auth!.sig).not.toBe(hello!.auth!.sig)

    const replayed = new WebSocket(`ws://127.0.0.1:${port}`)
    cleanups.push(() => replayed.terminate())
    const closed = new Promise<string>((r) => replayed.on('close', (code, reason) => r(`${code} ${String(reason)}`)))
    replayed.on('open', () => replayed.send(said[0]!))
    replayed.on('message', () => replayed.send(said[1]!))
    expect(await closed).toBe('4001 bad token')
  })

  it('a key other than the one the host lists under that id does not link', async () => {
    const { port } = await host()
    const { c, seen } = client(port, { auth: { ...authTo(port), key: newLinkKey() }, redials: 1, maxBackoffMs: 20 })
    c.connect()
    await eventually(() => seen.gaveUps.length === 1)
    expect(seen.gaveUps).toEqual(['unproven'])
  })

  it('an answer that is not the host’s own signature over this socket gets no hello', async () => {
    const answers: ((f: { nonce: string }, port: number) => object)[] = [
      (f) => ({ kind: 'proof', nonce: f.nonce, mac: credentialProof(verifierOf(TOKEN), f.nonce) }),
      (f) => ({ kind: 'proof', nonce: f.nonce, mac: hostProof(TOKEN, f.nonce) }),
      (f, port) => ({ ...(JSON.parse(proofFrame(f.nonce, port + 1)) as object) }),
      (_f, port) => ({ ...(JSON.parse(proofFrame(Buffer.alloc(24, 7).toString('base64url'), port)) as object) }),
      (f, port) => ({ ...(JSON.parse(proofFrame(f.nonce, port)) as object), hostKey: newLinkKey().publicKey.text }),
      (f, port) => ({ ...(JSON.parse(proofFrame(f.nonce, port)) as object), sig: undefined }),
    ]
    for (const [n, answer] of answers.entries()) {
      const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
      await new Promise<void>((r) => wss.once('listening', () => r()))
      cleanups.push(() => new Promise<void>((r) => wss.close(() => r())))
      const { port } = wss.address() as { port: number }
      const got: string[] = []
      wss.on('connection', (ws) =>
        ws.on('message', (d: Buffer) => {
          const f = JSON.parse(d.toString()) as { kind: string; nonce: string }
          got.push(f.kind)
          if (f.kind === 'prove') ws.send(JSON.stringify(answer(f, port)))
        }),
      )
      const { c, seen } = client(port, { redials: 1, maxBackoffMs: 20 })
      c.connect()
      await eventually(() => seen.gaveUps.length === 1)
      expect(seen.gaveUps, String(n)).toEqual(['unproven'])
      expect(got, String(n)).toEqual(['prove', 'prove'])
    }
  })
})
