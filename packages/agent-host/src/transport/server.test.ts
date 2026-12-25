import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { request, type IncomingHttpHeaders } from 'node:http'
import { connect as tcpConnect, type Socket } from 'node:net'
import { ATTACHMENT_MAX_BASE64, PROTOCOL_VERSION, SHOWS_MINIAPP_NAMES, SHOWS_HOST_REQUESTS, parseServerFrame, type NormalizedEvent } from '@cc/protocol'
import { HostServer, parseAllowedOrigins, versionMismatchMessage, type HostServerOptions, type RpcHandler } from './server.js'
import { sameSecret, type HttpGate, type HttpRoute } from './http.js'
import { bridgeToken } from './bridge-token.js'
import { limitedToken } from './limited-token.js'
import { sessionToken } from './session-token.js'
import { hostProof } from './host-proof.js'
import { eventually, quietFor, SLOW } from '../../../../tooling/test-timing.js'
import { refuse } from '../mail/mail.test-helpers.js'
import { METHOD_RIGHTS } from '../rpc.js'

const TOKEN = 'test-token'
let server: HostServer | null = null

afterEach(async () => {
  await server?.close()
  server = null
})

async function start(onRpc: RpcHandler = async () => ({ ok: true }), extra: Partial<HostServerOptions> = {}) {
  server = new HostServer({ rights: METHOD_RIGHTS, port: 0, token: TOKEN, onRpc, ...extra })
  const port = await server.listen()
  return { server: server!, port }
}

function connect(port: number, origin?: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, origin ? { origin } : undefined)
  const frames: Record<string, unknown>[] = []
  ws.on('message', (d) => frames.push(JSON.parse(String(d))))
  return {
    ws,
    frames,
    open: () => new Promise<void>((r) => ws.on('open', () => r())),
    closed: () => new Promise<number>((r) => ws.on('close', (code) => r(code))),
    send: (o: unknown) => ws.send(JSON.stringify(o)),
    wait: eventually,
  }
}

async function rpcCall(c: ReturnType<typeof connect>, id: string, method: string, params: unknown) {
  c.send({ kind: 'rpc', id, method, params })
  await c.wait(() => c.frames.some((f) => f.kind === 'res' && f.id === id))
  return c.frames.find((f) => f.kind === 'res' && f.id === id) as { ok: boolean; result?: Record<string, unknown>; error?: { message: string; data?: { refused?: string; rights?: string } } }
}

async function hello(port: number, origin?: string): Promise<Record<string, unknown>> {
  const c = connect(port, origin)
  await c.open()
  c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
  await c.wait(() => c.frames.length > 0)
  c.ws.close()
  return c.frames[0]!
}

async function rawUpgrade(port: number): Promise<{ sock: Socket; closed: Promise<void>; received: () => Buffer }> {
  const sock = tcpConnect(port, '127.0.0.1')
  let got = Buffer.alloc(0)
  sock.on('data', (d) => (got = Buffer.concat([got, d])))
  sock.on('error', () => {})
  const closed = new Promise<void>((r) => sock.once('close', () => r()))
  await new Promise<void>((r) => sock.once('connect', () => r()))
  sock.write(
    `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
      `Sec-WebSocket-Key: ${Buffer.from('0123456789abcdef').toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  )
  await eventually(() => got.toString('latin1').includes('\r\n\r\n'))
  expect(got.toString('latin1')).toContain('101')
  return { sock, closed, received: () => got }
}

function upgradeStatus(port: number): Promise<number> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`)
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
    ws.on('open', () => {
      ws.close()
      resolve(101)
    })
    ws.on('error', () => {})
  })
}

async function enter(port: number, token: string, shows: string[] = [SHOWS_HOST_REQUESTS]) {
  const c = connect(port, 'http://127.0.0.1:5173')
  const closed = c.closed()
  await c.open()
  c.send({ kind: 'hello', token, protocolVersion: PROTOCOL_VERSION, shows })
  const said = await Promise.race([closed, eventually(() => c.frames.length > 0).then(() => 'in' as const)])
  return { ...c, said, closed: () => closed }
}

async function startWithTabs() {
  const s = await start(async (method, _params, ctx) => (method === 'host.devServer' ? s.server.openTab(ctx!.client) : { rights: ctx!.rights, window: ctx!.window === true }))
  const codeFrom = async (c: ReturnType<typeof connect>) => {
    const { result } = await rpcCall(c, 'code', 'host.devServer', {})
    return new URLSearchParams(typeof result === 'string' ? result : '').get('code')!
  }
  return { ...s, codeFrom }
}

const KEY = 'k'.repeat(44)
const OTHER_KEY = 'o'.repeat(44)

describe('a tab opened from a window', () => {
  it('works as a window with the code and its own key, and again after a reload', async () => {
    const { port, codeFrom } = await startWithTabs()
    const code = await codeFrom(await enter(port, TOKEN))

    const first = await enter(port, `${code}.${KEY}`)
    expect(first.said).toBe('in')
    expect((await rpcCall(first, '1', 'projects.list', {})).result).toEqual({ rights: 'full', window: true })
    first.ws.close()
    await first.closed()

    const reloaded = await enter(port, `${code}.${KEY}`)
    expect((await rpcCall(reloaded, '1', 'projects.list', {})).result).toEqual({ rights: 'full', window: true })
  })

  it('is refused with the used code and no key, and the tab stays', async () => {
    const { port, codeFrom } = await startWithTabs()
    const code = await codeFrom(await enter(port, TOKEN))
    const tab = await enter(port, `${code}.${KEY}`)

    for (const token of [code, `${code}.`, `${code}.short`]) expect((await enter(port, token)).said, token).toBe(4001)
    expect((await rpcCall(tab, '1', 'projects.list', {})).ok).toBe(true)
  })

  it('ends when a second key comes with its code, so whoever was first keeps nothing', async () => {
    const { port, codeFrom } = await startWithTabs()
    const code = await codeFrom(await enter(port, TOKEN))
    const first = await enter(port, `${code}.${OTHER_KEY}`)
    expect(first.said).toBe('in')

    expect((await enter(port, `${code}.${KEY}`)).said).toBe(4001)
    expect(await first.closed()).toBe(4001)
    expect((await enter(port, `${code}.${OTHER_KEY}`)).said).toBe(4001)
  })

  it('gets no code for a further tab, so ending it ends all that came from its code', async () => {
    const { port, codeFrom } = await startWithTabs()
    const tab = await enter(port, `${await codeFrom(await enter(port, TOKEN))}.${KEY}`)
    expect((await rpcCall(tab, '1', 'host.devServer', {})).ok).toBe(false)
  })

  it('does nothing more once it is refused, also when it leaves the close unanswered', async () => {
    const calls: string[] = []
    const s = await start(async (method, _params, ctx) => {
      calls.push(method)
      return method === 'host.devServer' ? s.server.openTab(ctx!.client) : {}
    })
    const app = await enter(s.port, TOKEN)
    const { result } = await rpcCall(app, 'code', 'host.devServer', {})
    const code = new URLSearchParams(typeof result === 'string' ? result : '').get('code')!
    const first = await enter(s.port, `${code}.${OTHER_KEY}`)
    expect(first.said).toBe('in')
    first.ws.close = () => {}
    first.ws.pause()
    await enter(s.port, `${code}.${KEY}`)
    first.send({ kind: 'rpc', id: '1', method: 'trash.purge', params: {} })
    first.ws.resume()
    await first.closed()
    await rpcCall(app, '2', 'projects.list', {})
    expect(calls).toEqual(['host.devServer', 'projects.list'])
  })

  it.each([
    ['a script of the person', () => TOKEN, []],
    ['the limited credential', () => limitedToken(TOKEN), [SHOWS_HOST_REQUESTS]],
    ['a session', () => sessionToken(TOKEN, 's1'), [SHOWS_HOST_REQUESTS]],
  ])('gets no code when %s asks', async (_who, token, shows) => {
    const { port, codeFrom } = await startWithTabs()
    expect(await codeFrom(await enter(port, TOKEN))).toMatch(/./)
    const asker = await enter(port, token(), shows)
    expect(asker.said).toBe('in')
    expect((await rpcCall(asker, '1', 'host.devServer', {})).ok).toBe(false)
  })
})

const ev = (text: string): NormalizedEvent => ({ type: 'message_delta', sessionId: 's1', role: 'assistant', text })

describe('handshake', () => {
  it.each([
    ['the browser dev origin', 'http://127.0.0.1:5174'],
    ['the desktop dev origin', 'http://127.0.0.1:5173'],
    ['the Tauri origin', 'http://tauri.localhost'],
    ['the Tauri origin', 'https://tauri.localhost'],
    ['the Tauri origin', 'tauri://localhost'],
    ['a localhost dev origin', 'http://localhost:5173'],
    ['a localhost dev origin', 'http://localhost:5174'],
  ])('allows the token handshake from %s %s', async (_what, origin) => {
    const { port } = await start()

    const said = await hello(port, origin)

    expect(said).toMatchObject({ kind: 'hello_ok', protocolVersion: PROTOCOL_VERSION })
  })

  it.each([
    ['a malicious origin is rejected at the upgrade, before it can ever send a valid token', 'http://evil.example'],
    ['the literal null origin is not treated like a native no-origin connection', 'null'],
  ])('%s', async (_name, origin) => {
    const { port } = await start()
    const c = connect(port, origin)

    const observed = await new Promise<string>((resolve) => {
      c.ws.on('open', () => resolve('opened'))
      c.ws.on('error', (err) => resolve(err.message))
    })

    expect(observed).toContain('Unexpected server response')
    expect(observed).not.toBe('opened')
    c.ws.close()
  })

  it('a correct token gets hello_ok', async () => {
    const { port } = await start()
    expect(await hello(port)).toMatchObject({ kind: 'hello_ok', protocolVersion: PROTOCOL_VERSION, resyncRequired: false })
  })

  it('hello_ok says which build the host is and where it came from', async () => {
    const build = { commit: 'abc1234', protocolVersion: PROTOCOL_VERSION, bundlePath: '/Applications/Centralu.app' }
    const { port } = await start(undefined, { build })
    const said = await hello(port)
    expect(said).toMatchObject({ kind: 'hello_ok', build })
    expect(parseServerFrame(said).success).toBe(true)
  })

  it('hello_ok says whether the host runs with administrator rights, once that is known, and nothing before', async () => {
    let elevated: boolean | null = null
    const { port } = await start(undefined, { elevated: () => elevated })
    expect(await hello(port)).not.toHaveProperty('elevated')
    elevated = true
    const said = await hello(port)
    expect(said).toMatchObject({ kind: 'hello_ok', elevated: true })
    expect(parseServerFrame(said).success).toBe(true)
    elevated = false
    expect(await hello(port)).toMatchObject({ elevated: false })
  })

  it('hello_ok says which Windows logon the host runs in, once that is known, and nothing before or off Windows', async () => {
    let logon: 'network' | 'interactive' | null = null
    const { port } = await start(undefined, { logon: () => logon })
    expect(await hello(port)).not.toHaveProperty('logon')
    logon = 'network'
    const said = await hello(port)
    expect(said).toMatchObject({ kind: 'hello_ok', logon: 'network' })
    expect(parseServerFrame(said).success).toBe(true)
    logon = 'interactive'
    expect(await hello(port)).toMatchObject({ logon: 'interactive' })
  })

  it('empty server tokens are rejected before listen', async () => {
    expect(() => new HostServer({ rights: METHOD_RIGHTS, port: 0, token: '', onRpc: async () => ({ ok: true }) })).toThrow(/token/i)
  })

  it.each([' ', '\t', '\n', '   '])('a whitespace-only token (%j) is rejected by the same rule as the browser', (token) => {
    expect(() => new HostServer({ rights: METHOD_RIGHTS, port: 0, token, onRpc: async () => ({ ok: true }) })).toThrow(/token/i)
  })

  it('the host logs the fact when rejecting a disallowed origin', async () => {
    const logged: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
      logged.push(a.join(' '))
    })
    try {
      const { port } = await start()

      const c = connect(port, 'http://evil.example')
      await new Promise<void>((resolve) => {
        c.ws.on('open', () => resolve())
        c.ws.on('error', () => resolve())
      })
      c.ws.close()

      expect(logged.join('\n')).toContain('http://evil.example')
    } finally {
      spy.mockRestore()
    }
  })

  it('logs the rejection only once even when the same origin keeps retrying', async () => {
    const logged: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
      logged.push(a.join(' '))
    })
    try {
      const { port } = await start()
      const attempt = async (origin: string) => {
        const c = connect(port, origin)
        await new Promise<void>((resolve) => {
          c.ws.on('open', () => resolve())
          c.ws.on('error', () => resolve())
        })
        c.ws.close()
      }

      await attempt('http://evil.example')
      await attempt('http://evil.example')
      await attempt('http://evil.example')
      await attempt('http://other.example')

      expect(logged.filter((l) => l.includes('http://evil.example'))).toHaveLength(1)
      expect(logged.filter((l) => l.includes('http://other.example'))).toHaveLength(1)
    } finally {
      spy.mockRestore()
    }
  })

  it('the rejection-log memory does not grow without bound — origin is a value chosen from outside', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { port, server } = await start()
      for (let i = 0; i < 200; i++) {
        const c = connect(port, `http://evil-${i}.example`)
        await new Promise<void>((resolve) => {
          c.ws.on('open', () => resolve())
          c.ws.on('error', () => resolve())
        })
        c.ws.close()
      }

      const memo = (server as unknown as { loggedRejections: Set<string> }).loggedRejections
      expect(memo.size).toBeLessThanOrEqual(64)
    } finally {
      spy.mockRestore()
    }
  })

  it('CC_HOST_ALLOWED_ORIGINS replaces the default list and lets a connection through', async () => {
    server = new HostServer({ rights: METHOD_RIGHTS,
      port: 0,
      token: TOKEN,
      allowedOrigins: parseAllowedOrigins(' http://192.168.1.9:4000 , '),
      onRpc: async () => ({ ok: true }),
    })
    const port = await server.listen()

    const c = connect(port, 'http://192.168.1.9:4000')
    const upgrade = await new Promise<string>((resolve) => {
      c.ws.on('open', () => resolve('opened'))
      c.ws.on('error', (err) => resolve(err.message))
    })
    expect(upgrade).toBe('opened')
    c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    await c.wait(() => c.frames.length > 0)

    expect(c.frames[0]).toMatchObject({ kind: 'hello_ok' })
    c.ws.close()
  })

  it.each([undefined, '', '   ', ',', ' , , '])(
    'CC_HOST_ALLOWED_ORIGINS of %j is not treated as an override',
    (raw) => {
      expect(parseAllowedOrigins(raw)).toBeUndefined()
    },
  )
  it('a wrong token closes the connection', async () => {
    const { port } = await start()
    const c = connect(port)
    await c.open()
    c.send({ kind: 'hello', token: 'wrong', protocolVersion: PROTOCOL_VERSION })
    expect(await c.closed()).toBe(4001)
  })

  it('rejects a mismatched protocol version', async () => {
    const { port } = await start()
    const c = connect(port)
    await c.open()
    c.send({ kind: 'hello', token: TOKEN, protocolVersion: 999 })
    expect(await c.closed()).toBe(4002)
  })

  it('tells a newer app that the host is the side to update', async () => {
    const { port } = await start()
    const c = connect(port)
    await c.open()
    c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION + 1 })
    expect(await c.closed()).toBe(4002)
    const refusal = c.frames.find((f) => f.kind === 'res') as { error: { code: string; message: string } } | undefined
    expect(refusal?.error.code).toBe('version_mismatch')
    expect(refusal?.error.message).toContain(`host speaks protocol ${PROTOCOL_VERSION}`)
    expect(refusal?.error.message).toContain('update Centralu where the host runs')
  })

  it('hands the host protocol and version to the refused client as data, for a hub to read without parsing (#82)', async () => {
    const { port } = await start(undefined, { build: { commit: 'abc1234', protocolVersion: PROTOCOL_VERSION, version: '0.1.0-beta.11' } })
    const c = connect(port)
    await c.open()
    c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION + 1 })
    expect(await c.closed()).toBe(4002)
    const refusal = c.frames.find((f) => f.kind === 'res') as { error: { data?: unknown } } | undefined
    expect(refusal?.error.data).toEqual({ protocolVersion: PROTOCOL_VERSION, version: '0.1.0-beta.11' })
  })

  it('tells an older app that the app is the side to update, naming the host version', () => {
    const message = versionMismatchMessage(3, 2, '0.2.0')
    expect(message).toContain('Centralu 0.2.0 speaks protocol 3, this window speaks protocol 2')
    expect(message).toContain('update Centralu on this computer')
    expect(message).not.toContain('where the host runs')
  })

  it('closes the connection if RPC is sent without authenticating', async () => {
    const { port } = await start()
    const c = connect(port)
    await c.open()
    c.send({ kind: 'rpc', id: '1', method: 'sessions.list', params: {} })
    expect(await c.closed()).toBe(4001)
  })

  it('answers one prove before hello with the HMAC of the nonce, and still takes the hello after it', async () => {
    const { port } = await start()
    const c = connect(port)
    await c.open()
    const nonce = 'n'.repeat(32)
    c.send({ kind: 'prove', nonce })
    await c.wait(() => c.frames.length > 0)
    expect(c.frames[0]).toEqual({ kind: 'proof', nonce, mac: hostProof(TOKEN, nonce) })
    expect(JSON.stringify(c.frames)).not.toContain(TOKEN)
    c.send({ kind: 'rpc', id: '1', method: 'sessions.list', params: {} })
    expect(await c.closed()).toBe(4001)

    const d = connect(port)
    await d.open()
    d.send({ kind: 'prove', nonce })
    await d.wait(() => d.frames.length > 0)
    d.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    await d.wait(() => d.frames.length > 1)
    expect(d.frames[1]).toMatchObject({ kind: 'hello_ok' })
    d.ws.close()
  })

  it('refuses a second prove on one socket, and a nonce that is not base64url', async () => {
    const { port } = await start()
    const c = connect(port)
    await c.open()
    c.send({ kind: 'prove', nonce: 'a'.repeat(32) })
    await c.wait(() => c.frames.length > 0)
    c.send({ kind: 'prove', nonce: 'b'.repeat(32) })
    expect(await c.closed()).toBe(4001)
    const d = connect(port)
    await d.open()
    d.send({ kind: 'prove', nonce: 'bridge token v1\u0000s1' })
    expect(await d.closed()).toBe(4001)
  })

  it('closes a socket whose first frame is not a hello, whatever it is instead', async () => {
    const { port } = await start()
    for (const first of ['not json', JSON.stringify({ kind: 'nonsense' }), JSON.stringify({ kind: 'hello' })]) {
      const c = connect(port)
      await c.open()
      c.ws.send(first)
      expect(await c.closed()).toBe(4001)
    }
  })

  it('closes a socket whose hello frame is over the size allowed before hello', async () => {
    const { port } = await start()
    const c = connect(port)
    await c.open()
    c.ws.send(JSON.stringify({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION, pad: 'x'.repeat(65 * 1024) }))
    expect(await c.closed()).toBe(4001)
    expect(c.frames).toEqual([])
  })

  it('cuts a socket that is still sending a big frame before hello, long before the frame ends', async () => {
    const { port } = await start()
    const { sock, closed } = await rawUpgrade(port)
    const total = 30 * 1024 * 1024
    const header = Buffer.alloc(14)
    header[0] = 0x81
    header[1] = 0xff
    header.writeBigUInt64BE(BigInt(total), 2)
    let gone = false
    void closed.then(() => (gone = true))
    sock.write(header)
    const chunk = Buffer.alloc(64 * 1024, 0x61)
    let sent = 0
    while (!gone && sent < total) {
      const room = sock.write(chunk)
      sent += chunk.length
      if (!room) await Promise.race([new Promise((r) => sock.once('drain', r)), closed])
    }
    await closed
    expect(sent).toBeLessThan(total / 4)
  })

  it('still answers a malformed frame with an error once the socket is in', async () => {
    const { port } = await start()
    const c = connect(port)
    await c.open()
    c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    await c.wait(() => c.frames.length > 0)
    c.ws.send('not json')
    await c.wait(() => c.frames.length > 1)
    expect(c.frames[1]).toMatchObject({ kind: 'res', ok: false })
    c.ws.close()
  })

  it('refuses a new connection while the limit of sockets waiting for hello is held, and frees a slot when one leaves', async () => {
    const { port } = await start(undefined, { maxPendingHandshakes: 16 })
    const waiting: ReturnType<typeof connect>[] = []
    for (let i = 0; i < 16; i++) {
      const c = connect(port)
      await c.open()
      waiting.push(c)
    }
    const seventeenth = new WebSocket(`ws://127.0.0.1:${port}`)
    const refusal = await new Promise<string>((resolve) => {
      seventeenth.on('unexpected-response', (_req, res) => resolve(String(res.statusCode)))
      seventeenth.on('error', () => {})
      seventeenth.on('open', () => resolve('opened'))
    })
    expect(refusal).toBe('503')

    waiting[0]!.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    await waiting[0]!.wait(() => waiting[0]!.frames.length > 0)
    const again = connect(port)
    await again.open()
    again.ws.close()
    for (const c of waiting) c.ws.close()
  })

  it('gives a waiting slot back when its socket is gone, and not when the handshake deadline only starts closing it', async () => {
    const { port } = await start(undefined, { maxPendingHandshakes: 1, handshakeTimeoutMs: 100, closeGraceMs: 1500 })
    const { sock, closed, received } = await rawUpgrade(port)
    await eventually(() => received().includes(Buffer.from([0x88])))
    expect(sock.destroyed).toBe(false)
    expect(await upgradeStatus(port)).toBe(503)
    await closed
    expect(await upgradeStatus(port)).toBe(101)
  })

  it('cuts a refused socket that does not answer the close frame, so it cannot keep sending', async () => {
    const { port } = await start(undefined, { closeGraceMs: 100 })
    const { sock, closed } = await rawUpgrade(port)
    sock.write(Buffer.from([0x81, 0x82, 0, 0, 0, 0, 0x7b, 0x7d]))
    await closed
  })

  it('closes with 1009 a frame over the size limit, also after hello', async () => {
    const { port } = await start(undefined, { maxFrameBytes: 4096 })
    const c = connect(port)
    await c.open()
    c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    await c.wait(() => c.frames.length > 0)
    c.send({ kind: 'rpc', id: '1', method: 'x', params: { pad: 'x'.repeat(8192) } })
    expect(await c.closed()).toBe(1009)
  })

  it('still takes the largest attachment call after hello, and a file bigger than that', async () => {
    const seen: number[] = []
    const { port } = await start(async (method, params) => {
      seen.push((params as { dataBase64: string }).dataBase64.length)
      return { ok: true }
    })
    const c = connect(port)
    await c.open()
    c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    await c.wait(() => c.frames.length > 0)
    c.send({
      kind: 'rpc',
      id: '1',
      method: 'attachments.save',
      params: { sessionId: 's'.repeat(200), name: 'n'.repeat(4096), mime: 'image/png', dataBase64: 'A'.repeat(ATTACHMENT_MAX_BASE64) },
    })
    await c.wait(() => c.frames.length > 1, 20_000)
    expect(c.frames[1]).toMatchObject({ kind: 'res', id: '1', ok: true })
    const dropped = 'A'.repeat(Math.ceil((40 * 1024 * 1024) / 3) * 4)
    c.send({ kind: 'rpc', id: '2', method: 'fs.importFile', params: { projectId: 'p', toDir: '', name: 'big.bin', dataBase64: dropped } })
    await c.wait(() => c.frames.length > 2, 20_000)
    expect(c.frames[2]).toMatchObject({ kind: 'res', id: '2', ok: true })
    expect(seen).toEqual([ATTACHMENT_MAX_BASE64, dropped.length])
    c.ws.close()
  }, 30_000 * SLOW)
})

describe('RPC round trip', () => {
  it('names the connection a call came in on, and says once when a connection that passed hello ends (#392)', async () => {
    const calls: { method: string; client: number | undefined }[] = []
    const gone: number[] = []
    const { port } = await start(
      async (method: string, _p: unknown, ctx?: { client: number }) => {
        calls.push({ method, client: ctx?.client })
        return {}
      },
      { onClientGone: (client) => gone.push(client) },
    )
    const a = connect(port)
    const b = connect(port)
    await Promise.all([a.open(), b.open()])
    for (const c of [a, b]) c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    a.send({ kind: 'rpc', id: 'a1', method: 'from-a', params: {} })
    b.send({ kind: 'rpc', id: 'b1', method: 'from-b', params: {} })
    a.send({ kind: 'rpc', id: 'a2', method: 'from-a', params: {} })
    await a.wait(() => a.frames.filter((f) => f.kind === 'res').length === 2)
    await b.wait(() => b.frames.some((f) => f.kind === 'res'))
    const of = (m: string) => [...new Set(calls.filter((c) => c.method === m).map((c) => c.client))]
    expect(of('from-a')).toHaveLength(1)
    expect(of('from-b')).toHaveLength(1)
    expect(of('from-a')[0]).not.toBe(of('from-b')[0])

    const stranger = connect(port)
    await stranger.open()
    stranger.ws.close()
    a.ws.close()
    await a.wait(() => gone.length === 1)
    await quietFor(100)
    expect(gone).toEqual(of('from-a'))
    b.ws.terminate()
    await b.wait(() => gone.length === 2)
    expect(gone).toEqual([...of('from-a'), ...of('from-b')])
  })

  it('says with which rights a call came in, what the program called itself in its hello, and whether it is the window (#1405)', async () => {
    const seen: { rights?: string; label?: string | null; window?: true }[] = []
    const { port } = await start(async (_m: string, _p: unknown, ctx?: { rights?: string; label?: string | null; window?: true }) => {
      seen.push({ rights: ctx?.rights, label: ctx?.label, ...(ctx?.window ? { window: ctx.window } : {}) })
      return {}
    })
    const [script, window, hub, silent] = [connect(port), connect(port), connect(port), connect(port)]
    await Promise.all([script.open(), window.open(), hub.open(), silent.open()])
    script.send({ kind: 'hello', token: limitedToken(TOKEN), protocolVersion: PROTOCOL_VERSION, client: 'ci runner', shows: [SHOWS_HOST_REQUESTS] })
    window.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION, shows: [SHOWS_HOST_REQUESTS] })
    hub.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION, client: 'hub' })
    silent.send({ kind: 'hello', token: limitedToken(TOKEN), protocolVersion: PROTOCOL_VERSION })
    for (const c of [script, window, hub, silent]) c.send({ kind: 'rpc', id: 'r', method: 'sessions.list', params: {} })
    await Promise.all([script, window, hub, silent].map((c) => c.wait(() => c.frames.some((f) => f.kind === 'res'))))
    expect(seen).toEqual(
      expect.arrayContaining([
        { rights: 'limited', label: 'ci runner' },
        { rights: 'full', label: null, window: true },
        { rights: 'full', label: 'hub' },
        { rights: 'limited', label: null },
      ]),
    )
    expect(seen).toHaveLength(4)
    for (const c of [script, window, hub, silent]) c.ws.close()
  })

  it('returns the result', async () => {
    const { port } = await start(async () => ({ hello: 'world' }) as never)
    const c = connect(port)
    await c.open()
    c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    c.send({ kind: 'rpc', id: 'r1', method: 'x', params: {} })
    await c.wait(() => c.frames.some((f) => f.kind === 'res'))
    expect(c.frames.find((f) => f.kind === 'res')).toMatchObject({ id: 'r1', ok: true, result: { hello: 'world' } })
    c.ws.close()
  })

  it('converts a handler error into a ProtocolError', async () => {
    const { port } = await start(async () => {
      throw Object.assign(new Error('session not found'), { code: 'session_not_found' })
    })
    const c = connect(port)
    await c.open()
    c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    c.send({ kind: 'rpc', id: 'r1', method: 'x', params: {} })
    await c.wait(() => c.frames.some((f) => f.kind === 'res'))
    expect(c.frames.find((f) => f.kind === 'res')).toMatchObject({
      ok: false,
      error: { code: 'session_not_found', message: 'session not found' },
    })
    c.ws.close()
  })

  it('an error code the protocol does not know goes out as internal, with the message carried through as is', async () => {
    const { port } = await start(async () => {
      throw Object.assign(new Error("ENOENT: no such file or directory, stat '/p/item.yml'"), { code: 'ENOENT' })
    })
    const c = connect(port)
    await c.open()
    c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    c.send({ kind: 'rpc', id: 'r1', method: 'fs.readFile', params: {} })
    await c.wait(() => c.frames.some((f) => f.kind === 'res'))
    expect(c.frames.find((f) => f.kind === 'res')).toMatchObject({
      ok: false,
      error: { code: 'internal', message: "ENOENT: no such file or directory, stat '/p/item.yml'" },
    })
    c.ws.close()
  })

  it('a refusal of mail reaches the window as `refused` with its reason, and is not worth a retry', async () => {
    const { port } = await start(async () => {
      throw refuse('answered', 'that mail is already answered')
    })
    const c = connect(port)
    await c.open()
    c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    c.send({ kind: 'rpc', id: 'r1', method: 'agents.send', params: {} })
    await c.wait(() => c.frames.some((f) => f.kind === 'res'))
    expect(c.frames.find((f) => f.kind === 'res')).toMatchObject({
      ok: false,
      error: { code: 'refused', message: 'that mail is already answered', retryable: false, data: { reason: 'answered' } },
    })
    c.ws.close()
  })

  it('a call the hub could not pass to an away machine says to retry, and which machine, in data (#82)', async () => {
    const { port } = await start(async () => {
      throw Object.assign(new Error('Remote box is not reachable right now'), { code: 'internal', retryable: true, data: { machine: 'm1', reason: 'unreachable' } })
    })
    const c = connect(port)
    await c.open()
    c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    c.send({ kind: 'rpc', id: 'r1', method: 'agents.send', params: {} })
    await c.wait(() => c.frames.some((f) => f.kind === 'res'))
    expect(c.frames.find((f) => f.kind === 'res')).toMatchObject({
      ok: false,
      error: { code: 'internal', retryable: true, data: { machine: 'm1', reason: 'unreachable' } },
    })
    c.ws.close()
  })
})

describe('a call to a client: the reverse direction (#550)', () => {
  async function inClient(port: number) {
    const c = connect(port)
    await c.open()
    c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    c.send({ kind: 'rpc', id: 'who', method: 'whoami', params: {} })
    await c.wait(() => c.frames.some((f) => f.kind === 'res' && f.id === 'who'))
    const client = (c.frames.find((f) => f.id === 'who') as { result: { client: number } }).result.client
    return { c, client }
  }
  const echoClient: RpcHandler = async (_m, _p, ctx) => ({ client: ctx?.client })
  const calls = (c: ReturnType<typeof connect>) => c.frames.filter((f) => f.kind === 'rpc') as { id: string; method: string; params: Record<string, unknown> }[]

  it('reaches only the socket it names, and resolves with its answer or rejects with its refusal', async () => {
    const { server, port } = await start(echoClient)
    const a = await inClient(port)
    const b = await inClient(port)
    const ok = server.call(a.client, 'hub.projects', { x: 1 })
    await a.c.wait(() => calls(a.c).length === 1)
    expect(calls(b.c)).toEqual([])
    const sent = calls(a.c)[0]!
    expect(sent).toMatchObject({ method: 'hub.projects', params: { x: 1 } })
    b.c.send({ kind: 'res', id: sent.id, ok: true, result: 'from b' })
    a.c.send({ kind: 'res', id: 'h-never', ok: true, result: 'stray' })
    a.c.send({ kind: 'res', id: sent.id, ok: true, result: { projects: [] } })
    await expect(ok).resolves.toEqual({ projects: [] })

    const refused = server.call(a.client, 'hub.askProject', {})
    await a.c.wait(() => calls(a.c).length === 2)
    a.c.send({ kind: 'res', id: calls(a.c)[1]!.id, ok: false, error: { code: 'internal', message: 'switched off', retryable: false } })
    await expect(refused).rejects.toThrow('switched off')

    const garbled = server.call(a.client, 'hub.projects', {})
    await a.c.wait(() => calls(a.c).length === 3)
    a.c.send({ kind: 'res', id: calls(a.c)[2]!.id, ok: false, error: { code: 'no_such_code', message: 7 } })
    await expect(garbled).rejects.toThrow('answered in a form this host does not read')
  })

  it('fails at once for a client that is gone, and a waiting call when its socket goes', async () => {
    const { server, port } = await start(echoClient)
    const a = await inClient(port)
    const waiting = server.call(a.client, 'hub.askProject', {})
    await a.c.wait(() => calls(a.c).length === 1)
    a.c.ws.close()
    await expect(waiting).rejects.toThrow('The connection ended before it answered')
    await expect(server.call(a.client, 'hub.projects', {})).rejects.toThrow('That connection is not open')
    await expect(server.call(9999, 'hub.projects', {})).rejects.toThrow('That connection is not open')
  })

  it('withdraws a call with call.cancel when its signal fires, and is bounded by its timeout', async () => {
    const { server, port } = await start(echoClient)
    const a = await inClient(port)
    const ctl = new AbortController()
    const asked = server.call(a.client, 'hub.askProject', {}, { signal: ctl.signal })
    await a.c.wait(() => calls(a.c).length === 1)
    ctl.abort()
    await expect(asked).rejects.toThrow('cancelled')
    await a.c.wait(() => calls(a.c).length === 2)
    expect(calls(a.c)[1]).toMatchObject({ method: 'call.cancel', params: { id: calls(a.c)[0]!.id } })
    await expect(server.call(a.client, 'hub.projects', {}, { timeoutMs: 30 })).rejects.toThrow('did not answer hub.projects in time')
    await a.c.wait(() => calls(a.c).length === 4)
    expect(calls(a.c)[3]).toMatchObject({ method: 'call.cancel', params: { id: calls(a.c)[2]!.id } })
  })

  it('never calls a bridge, and takes no answer from a socket before hello', async () => {
    const { server, port } = await start(echoClient)
    const bridge = connect(port)
    await bridge.open()
    bridge.send({ kind: 'hello', token: bridgeToken(TOKEN, 's1'), protocolVersion: PROTOCOL_VERSION })
    await bridge.wait(() => bridge.frames.some((f) => f.kind === 'hello_ok'))
    await expect(server.call(1, 'hub.projects', {})).rejects.toThrow('That connection is not open')
    const early = connect(port)
    await early.open()
    early.send({ kind: 'res', id: 'h1', ok: true, result: null })
    expect(await early.closed()).toBe(4001)
  })
})

describe("the Codex bridge's credential (#382)", () => {
  async function bridgeConn(port: number, token: string) {
    const c = connect(port)
    await c.open()
    c.send({ kind: 'hello', token, protocolVersion: PROTOCOL_VERSION })
    return c
  }
  const recorder = () => {
    const calls: [string, unknown][] = []
    const onRpc = async (method: string, params: unknown) => {
      calls.push([method, params])
      return { text: 'ran' } as never
    }
    return { calls, onRpc }
  }
  const resOf = async (c: ReturnType<typeof connect>, id: string) => {
    await c.wait(() => c.frames.some((f) => f.kind === 'res' && f.id === id))
    return c.frames.find((f) => f.kind === 'res' && f.id === id) as { ok: boolean; error?: { message: string } }
  }

  it("is accepted at hello and carries the bridge's own calls for its own session", async () => {
    const { calls, onRpc } = recorder()
    const { port } = await start(onRpc)
    const c = await bridgeConn(port, bridgeToken(TOKEN, 's1'))
    c.send({ kind: 'rpc', id: 'a', method: 'assistant.tool', params: { sessionId: 's1', name: 'list_sessions', args: {} } })
    c.send({ kind: 'rpc', id: 'b', method: 'assistant.tools', params: { sessionId: 's1' } })
    expect(await resOf(c, 'a')).toMatchObject({ ok: true })
    expect(await resOf(c, 'b')).toMatchObject({ ok: true })
    expect(c.frames[0]).toMatchObject({ kind: 'hello_ok' })
    expect(calls.map(([m]) => m)).toEqual(['assistant.tool', 'assistant.tools'])
    c.ws.close()
  })

  it('cannot call any RPC the bridge does not send, even naming its own session; the handler never sees it', async () => {
    const { calls, onRpc } = recorder()
    const { port } = await start(onRpc)
    const c = await bridgeConn(port, bridgeToken(TOKEN, 's1'))
    const attempts: [string, unknown][] = [
      ['agents.updateSettings', { sessionId: 's1', permissionPreset: 'auto' }],
      ['projects.setTrusted', { projectId: 'p1', trusted: true }],
      ['sessions.list', {}],
      ['terminals.open', { sessionId: 's1' }],
      ['apps.sessionCall', { sessionId: 's1', server: 'app-x', name: 't', args: {} }],
    ]
    attempts.forEach(([method, params], i) => c.send({ kind: 'rpc', id: `x${i}`, method, params }))
    for (let i = 0; i < attempts.length; i++) {
      const res = await resOf(c, `x${i}`)
      expect(res.ok).toBe(false)
      expect(res.error?.message).toContain(`cannot call ${attempts[i]![0]}`)
    }
    expect(calls).toEqual([])
    c.ws.close()
  })


  it("cannot call for another session, nor list the full assistant set by naming none", async () => {
    const { calls, onRpc } = recorder()
    const { port } = await start(onRpc)
    const c = await bridgeConn(port, bridgeToken(TOKEN, 's1'))
    c.send({ kind: 'rpc', id: 'o', method: 'assistant.tool', params: { sessionId: 's2', name: 'list_sessions', args: {} } })
    c.send({ kind: 'rpc', id: 'n', method: 'assistant.tools', params: {} })
    for (const id of ['o', 'n']) {
      const res = await resOf(c, id)
      expect(res.ok).toBe(false)
      expect(res.error?.message).toContain('for another session')
    }
    expect(calls).toEqual([])
    c.ws.close()
  })

  it('gets no replay, no broadcast and no terminal output: it is not a client', async () => {
    const { server: srv, port } = await start()
    srv.broadcast(ev('before'))
    const bridge = await bridgeConn(port, bridgeToken(TOKEN, 's1'))
    const app = connect(port)
    await app.open()
    app.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    await bridge.wait(() => bridge.frames.length > 0)
    await app.wait(() => app.frames.some((f) => f.kind === 'event'))
    srv.broadcast(ev('after'))
    srv.pushTerminal({ terminalId: 't1', data: 'secret output' })
    await app.wait(() => app.frames.filter((f) => f.kind === 'event').length === 2 && app.frames.some((f) => f.kind === 'term'))
    bridge.send({ kind: 'rpc', id: 'r', method: 'assistant.tools', params: { sessionId: 's1' } })
    await resOf(bridge, 'r')
    expect(bridge.frames.map((f) => f.kind)).toEqual(['hello_ok', 'res'])
    bridge.ws.close()
    app.ws.close()
  })

  it("is accepted by the next host given the same token, as after a keeper's swap", async () => {
    const first = await start()
    const credential = bridgeToken(TOKEN, 's1')
    await first.server.close()
    server = null
    const { port } = await start()
    const c = await bridgeConn(port, credential)
    await c.wait(() => c.frames.length > 0)
    expect(c.frames[0]).toMatchObject({ kind: 'hello_ok' })
    c.ws.close()
  })

  it.each([
    ["another host's credential", () => bridgeToken('another-token', 's1')],
    ['a credential with its session swapped', () => bridgeToken(TOKEN, 's1').replace(':s1:', ':s2:')],
    ['a credential with no mac', () => 'ccb1:s1:'],
    ['a credential naming something that is not a session id', () => bridgeToken(TOKEN, '../x')],
  ])('%s is refused like a wrong token', async (_, make) => {
    const { port } = await start()
    const c = await bridgeConn(port, make())
    const outcome = await Promise.race([c.closed(), c.wait(() => c.frames.length > 0).then(() => c.frames[0]!.kind)])
    expect(outcome).toBe(4001)
    c.ws.close()
  })
})

describe('reconnect restoration', () => {
  it('receives events that happened while disconnected, via afterSeq', async () => {
    const { server: srv, port } = await start()

    const c1 = connect(port)
    await c1.open()
    c1.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    await c1.wait(() => c1.frames.length > 0)
    srv.broadcast(ev('1'))
    srv.broadcast(ev('2'))
    await c1.wait(() => c1.frames.filter((f) => f.kind === 'event').length === 2)
    c1.ws.close()

    srv.broadcast(ev('3'))
    srv.broadcast(ev('4'))

    const c2 = connect(port)
    await c2.open()
    const epoch = (c1.frames[0] as { streamEpoch: string }).streamEpoch
    expect(epoch).toBe(srv.streamEpoch)
    c2.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION, afterSeq: 2, streamEpoch: epoch })
    await c2.wait(() => c2.frames.filter((f) => f.kind === 'event').length === 2)

    const replayed = c2.frames.filter((f) => f.kind === 'event')
    expect(replayed.map((f) => f.seq)).toEqual([3, 4])
    expect(c2.frames[0]).toMatchObject({ kind: 'hello_ok', resyncRequired: false, currentSeq: 4, streamEpoch: epoch })
    c2.ws.close()
  })

  it('broadcasts to multiple clients', async () => {
    const { server: srv, port } = await start()
    const a = connect(port)
    const b = connect(port)
    await Promise.all([a.open(), b.open()])
    for (const c of [a, b]) c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    await Promise.all([a.wait(() => a.frames.length > 0), b.wait(() => b.frames.length > 0)])
    srv.broadcast(ev('x'))
    await Promise.all([
      a.wait(() => a.frames.some((f) => f.kind === 'event')),
      b.wait(() => b.frames.some((f) => f.kind === 'event')),
    ])
    a.ws.close()
    b.ws.close()
  })
})

describe('HTTP door', () => {
  const SECRET = 'S'.repeat(20) + 'ecret-for-the-http-gate-01'

  type Seen = { method: string; path: string; query: Record<string, string>; probe?: string; params: readonly string[] }

  async function startGate(http: HttpGate) {
    server = new HostServer({ rights: METHOD_RIGHTS, port: 0, token: TOKEN, onRpc: async () => ({ ok: true }), http })
    return server.listen()
  }

  const startHttp = (routes: HttpRoute[]) => startGate({ secret: SECRET, routes })

  function raw(port: number, method: string, path: string, headers: Record<string, string> = {}) {
    return new Promise<{ status: number; body: string; headers: IncomingHttpHeaders }>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
        let body = ''
        res.on('data', (d) => (body += d))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }))
      })
      req.on('error', reject)
      req.end()
    })
  }

  function echoRoutes(seen: Seen[]): HttpRoute[] {
    return [
      {
        method: 'GET',
        path: '/echo',
        handle: (r) => {
          seen.push({ method: r.method, path: r.path, query: Object.fromEntries(r.query), probe: r.headers['x-probe'] as string | undefined, params: r.params })
          return { status: 200, headers: { 'Content-Type': 'text/plain' }, body: 'echo' }
        },
      },
      {
        method: 'POST',
        path: '/echo',
        handle: () => ({ status: 200, body: 'posted' }),
      },
      {
        method: 'GET',
        path: /\/items\/([a-z]+)\/(\d+)/,
        handle: (r) => {
          seen.push({ method: r.method, path: r.path, query: {}, params: r.params })
          return { status: 200, body: `item ${r.params[0]} ${r.params[1]}` }
        },
      },
      {
        method: 'GET',
        path: '/slow',
        handle: async () => {
          await quietFor(30)
          return { status: 200, body: 'late' }
        },
      },
      { method: 'GET', path: '/nothing-here', handle: () => null },
      {
        method: 'GET',
        path: '/boom',
        handle: () => {
          throw new Error('ENOENT: /Users/someone/.centralu/secret-file')
        },
      },
    ]
  }

  it('a route receives method, path, query, and headers, and can answer asynchronously', async () => {
    const seen: Seen[] = []
    const port = await startHttp(echoRoutes(seen))

    const echo = await raw(port, 'GET', `/${SECRET}/echo?x=1&y=two`, { 'x-probe': 'hello' })
    const posted = await raw(port, 'POST', `/${SECRET}/echo`)
    const item = await raw(port, 'GET', `/${SECRET}/items/abc/42`)
    const late = await raw(port, 'GET', `/${SECRET}/slow`)

    expect(echo).toMatchObject({ status: 200, body: 'echo' })
    expect(posted).toMatchObject({ status: 200, body: 'posted' })
    expect(item).toMatchObject({ status: 200, body: 'item abc 42' })
    expect(late).toMatchObject({ status: 200, body: 'late' })
    expect(seen[0]).toEqual({ method: 'GET', path: '/echo', query: { x: '1', y: 'two' }, probe: 'hello', params: [] })
    expect(seen[1]).toMatchObject({ path: '/items/abc/42', params: ['abc', '42'] })
  })

  it('a page that cannot be made is not found, and the log says why without the address', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const port = await startGate({ page: async () => Promise.reject(new Error('the disk is away')) })
      expect(await raw(port, 'GET', `/${'k'.repeat(43)}/`)).toMatchObject({ status: 404 })
      expect(log.mock.calls).toEqual([['[agent-host] http page failed: the disk is away']])
    } finally {
      log.mockRestore()
    }
  })

  it('a page with an address of its own opens by a GET of that address and by nothing else', async () => {
    const KEY = 'K'.repeat(43)
    const port = await startGate({ page: async (key, path) => (key === KEY && path === '/' ? { status: 200, body: 'page' } : null) })
    expect(await raw(port, 'GET', `/${KEY}/`)).toMatchObject({ status: 200, body: 'page' })
    for (const [method, path] of [['POST', `/${KEY}/`], ['GET', `/${KEY}/echo`], ['GET', `/${SECRET}/`], ['GET', `/${'L'.repeat(43)}/`]] as const)
      expect({ method, path, status: (await raw(port, method, path)).status }).toEqual({ method, path, status: 404 })
  })

  it('a different method or a path that does not match in full is a 404', async () => {
    const port = await startHttp(echoRoutes([]))

    for (const [method, path] of [
      ['DELETE', '/echo'],
      ['HEAD', '/echo'],
      ['GET', '/items/abc/42/more'],
      ['GET', '/x/items/abc/42'],
      ['GET', '/items/ABC/42'],
      ['GET', '/nothing-here'],
    ] as const) {
      const r = await raw(port, method, `/${SECRET}${path}`)
      expect({ method, path, status: r.status }).toEqual({ method, path, status: 404 })
    }
  })

  it("refuses a route that only matches as a prefix: '/views/x/../../secret' is a 404 for '/views/x', and never a way past the route", async () => {
    const seen: string[] = []
    const port = await startHttp([{ method: 'GET', path: /\/views\/([a-z]+)/, handle: (r) => (seen.push(r.path), { status: 200, body: 'view' }) }])

    const ok = await raw(port, 'GET', `/${SECRET}/views/x`)
    const attacks = await Promise.all(['/views/x/../../secret', '/views/x/', '/views/x/y', '/api/views/x'].map((p) => raw(port, 'GET', `/${SECRET}${p}`)))

    expect(ok).toMatchObject({ status: 200, body: 'view' })
    expect(attacks.map((r) => r.status)).toEqual([404, 404, 404, 404])
    expect(seen).toEqual(['/views/x'])
  })

  it('a handler that throws is a 500, and the reason is never carried in the response', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const port = await startHttp(echoRoutes([]))
      const r = await raw(port, 'GET', `/${SECRET}/boom`)
      expect(r.status).toBe(500)
      expect(r.body).toBe('internal error')
      expect(r.body).not.toContain('ENOENT')
      const logged = spy.mock.calls.map((c) => c.join(' ')).join('\n')
      expect(logged).toContain('ENOENT')
      expect(logged).not.toContain(SECRET)
    } finally {
      spy.mockRestore()
    }
  })

  it('reaching it without the secret is nothing but 404, indistinguishable between a wrong secret and a nonexistent route', async () => {
    const seen: Seen[] = []
    const port = await startHttp(echoRoutes(seen))
    const wrong = SECRET.slice(0, -1) + (SECRET.endsWith('1') ? '2' : '1')
    const paths = [
      '/',
      '/echo',
      '/items/abc/42',
      '/slow',
      '/favicon.ico',
      `/${wrong}/echo`,
      `/${SECRET.slice(0, -1)}/echo`,
      `/${SECRET}x/echo`,
      `/${SECRET.toLowerCase()}/echo`,
      `/x/${SECRET}/echo`,
      `//${SECRET}/echo`,
      `/%2F${SECRET}/echo`,
      `/${encodeURIComponent(SECRET).replace('S', '%53')}/echo`,
      `/x/../echo`,
      `/${wrong}/../echo`,
      `/echo?secret=${SECRET}`,
    ]
    const answers = new Set<string>()
    for (const method of ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS']) {
      for (const path of paths) {
        const r = await raw(port, method, path, { 'x-secret': SECRET, authorization: `Bearer ${SECRET}` })
        answers.add(JSON.stringify({ status: r.status, body: r.body, type: r.headers['content-type'] }))
      }
    }
    const noRoute = await raw(port, 'GET', `/${SECRET}/no-such-route`)
    answers.add(JSON.stringify({ status: noRoute.status, body: noRoute.body, type: noRoute.headers['content-type'] }))

    expect([...answers]).toEqual([JSON.stringify({ status: 404, body: 'not found', type: 'text/plain; charset=utf-8' })])
    expect(seen).toEqual([])
  })

  it('every response cuts off referrer — the secret is in the path, so a view must never inherit it', async () => {
    const port = await startHttp(echoRoutes([]))
    for (const path of [`/${SECRET}/echo`, '/echo', `/${SECRET}/nope`]) {
      const r = await raw(port, 'GET', path)
      expect(r.headers['referrer-policy']).toBe('no-referrer')
      expect(r.headers['cache-control']).toBe('no-store')
    }
  })

  it('every HTTP request is a 404 with no gate (the same as the old default)', async () => {
    const { port } = await start()
    for (const path of ['/', '/echo', `/${SECRET}/echo`]) expect((await raw(port, 'GET', path)).status).toBe(404)
  })

  it.each(['', 'short-secret', 'x'.repeat(31), `${'y'.repeat(40)}/slash`, `${'z'.repeat(40)} space`])(
    'rejects the secret value %j — too short, or cannot fit in one URL segment',
    (secret) => {
      expect(() => new HostServer({ rights: METHOD_RIGHTS, port: 0, token: TOKEN, onRpc: async () => ({ ok: true }), http: { secret, routes: [] } })).toThrow(/secret/i)
    },
  )

  it("WebSocket's origin and token rules stay unchanged even with an HTTP door present", async () => {
    const port = await startHttp(echoRoutes([]))

    const good = connect(port, 'http://127.0.0.1:5174')
    await good.open()
    good.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    await good.wait(() => good.frames.length > 0)
    expect(good.frames[0]).toMatchObject({ kind: 'hello_ok' })
    good.ws.close()

    for (const origin of ['http://evil.example', 'null']) {
      const bad = connect(port, origin)
      const observed = await new Promise<string>((resolve) => {
        bad.ws.on('open', () => resolve('opened'))
        bad.ws.on('error', (err) => resolve(err.message))
      })
      expect(observed).toContain('Unexpected server response')
      bad.ws.close()
    }

    const wrongToken = connect(port)
    await wrongToken.open()
    wrongToken.send({ kind: 'hello', token: 'wrong', protocolVersion: PROTOCOL_VERSION })
    expect(await wrongToken.closed()).toBe(4001)
  })
})

describe('sameSecret', () => {
  it('only equal values are true — it does not bail out early even for different lengths', () => {
    expect(sameSecret('abc', 'abc')).toBe(true)
    expect(sameSecret('abc', 'abd')).toBe(false)
    expect(sameSecret('ab', 'abc')).toBe(false)
    expect(sameSecret('', 'abc')).toBe(false)
  })
})

describe('host lifetime and replay (#82)', () => {
  const hello = (extra: Record<string, unknown> = {}) => ({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION, ...extra })
  const events = (c: ReturnType<typeof connect>) => c.frames.filter((f) => f.kind === 'event')

  async function greet(port: number, extra: Record<string, unknown> = {}) {
    const c = connect(port)
    await c.open()
    c.send(hello(extra))
    c.send({ kind: 'rpc', id: 'probe', method: 'x', params: {} })
    await c.wait(() => c.frames.some((f) => f.kind === 'res' && f.id === 'probe'))
    return c
  }

  it('a cursor issued by a host that has since restarted gets a resync and none of the new host\'s events', async () => {
    const before = await start()
    const epochBefore = before.server.streamEpoch
    for (const t of ['A1', 'A2', 'A3']) before.server.broadcast(ev(t))
    await before.server.close()
    server = null
    const after = await start()
    for (const t of ['B1', 'B2', 'B3', 'B4', 'B5']) after.server.broadcast(ev(t))
    expect(after.server.streamEpoch).not.toBe(epochBefore)

    const c = await greet(after.port, { afterSeq: 3, streamEpoch: epochBefore })
    expect(c.frames[0]).toMatchObject({ kind: 'hello_ok', resyncRequired: true, currentSeq: 5, streamEpoch: after.server.streamEpoch })
    expect(events(c)).toEqual([])
    c.ws.close()
  })

  it('a positive cursor with no epoch gets a resync, even when that seq exists in this lifetime', async () => {
    const { server: srv, port } = await start()
    srv.broadcast(ev('1'))
    srv.broadcast(ev('2'))
    const c = await greet(port, { afterSeq: 1 })
    expect(c.frames[0]).toMatchObject({ kind: 'hello_ok', resyncRequired: true, currentSeq: 2 })
    expect(events(c)).toEqual([])
    c.ws.close()
  })

  it('a second hello on the same socket does not replay the window again', async () => {
    const { server: srv, port } = await start()
    srv.broadcast(ev('1'))
    srv.broadcast(ev('2'))
    const c = connect(port)
    await c.open()
    c.send(hello({ afterSeq: 1, streamEpoch: srv.streamEpoch }))
    c.send(hello({ afterSeq: 1, streamEpoch: srv.streamEpoch }))
    c.send({ kind: 'rpc', id: 'probe', method: 'x', params: {} })
    await c.wait(() => c.frames.some((f) => f.kind === 'res' && f.id === 'probe'))
    expect(events(c).map((f) => f.seq)).toEqual([2])
    expect(c.frames.filter((f) => f.kind === 'hello_ok')).toHaveLength(1)
    c.ws.close()
  })

  it.each([
    ['one oversized event', ['x'.repeat(1_200)]],
    ['many events that only together exceed the budget', Array.from({ length: 8 }, () => '한'.repeat(40))],
  ])('%s: a resync instead of a replay, on every reconnect, and the socket stays usable', async (_name, texts) => {
    const { server: srv, port } = await start(undefined, { replayBudgetBytes: 600 })
    srv.broadcast(ev('cursor'))
    for (const t of texts) srv.broadcast(ev(t))
    for (const afterSeq of [1, 1, 0]) {
      const c = await greet(port, { afterSeq, streamEpoch: srv.streamEpoch })
      expect(c.frames[0]).toMatchObject({ kind: 'hello_ok', resyncRequired: true, currentSeq: texts.length + 1 })
      expect(events(c)).toEqual([])
      expect(c.ws.readyState).toBe(WebSocket.OPEN)
      c.ws.close()
    }
  })

  it('prices WebSocket framing too: a replay whose payload fits but whose frames do not is a resync', async () => {
    const { server: srv } = await start()
    srv.broadcast(ev('cursor'))
    for (let i = 0; i < 20; i++) srv.broadcast(ev(`e${i}`))
    const frames = Array.from({ length: 20 }, (_, i) =>
      JSON.stringify({ kind: 'event', seq: i + 2, event: ev(`e${i}`) }),
    )
    const helloOk = JSON.stringify({ kind: 'hello_ok', protocolVersion: PROTOCOL_VERSION, resyncRequired: false, currentSeq: 21, streamEpoch: srv.streamEpoch })
    const wire = (f: string) => Buffer.byteLength(f) + (Buffer.byteLength(f) < 126 ? 2 : 4)
    const payload = Buffer.byteLength(helloOk) + frames.reduce((n, f) => n + Buffer.byteLength(f), 0)
    const onWire = wire(helloOk) + frames.reduce((n, f) => n + wire(f), 0)
    expect(onWire - payload).toBeGreaterThanOrEqual(42)
    await srv.close()
    server = null

    const tight = await start(undefined, { replayBudgetBytes: payload + 10 })
    tight.server.broadcast(ev('cursor'))
    for (let i = 0; i < 20; i++) tight.server.broadcast(ev(`e${i}`))
    const c = await greet(tight.port, { afterSeq: 1, streamEpoch: tight.server.streamEpoch })
    expect(c.frames[0]).toMatchObject({ resyncRequired: true })
    expect(events(c)).toEqual([])
    c.ws.close()
  })

  it('still replays a window that fits, in order', async () => {
    const { server: srv, port } = await start(undefined, { replayBudgetBytes: 600 })
    for (const t of ['1', '2', '3']) srv.broadcast(ev(t))
    const c = await greet(port, { afterSeq: 1, streamEpoch: srv.streamEpoch })
    expect(c.frames[0]).toMatchObject({ kind: 'hello_ok', resyncRequired: false })
    expect(events(c).map((f) => f.seq)).toEqual([2, 3])
    c.ws.close()
  })

  it('sends a replay as the text it already sent, without writing the events out again (#3164)', async () => {
    const { server: srv, port } = await start()
    for (const t of ['1', '2', '3']) srv.broadcast(ev(t))
    const write = vi.spyOn(JSON, 'stringify')
    try {
      const c = await greet(port, { afterSeq: 1, streamEpoch: srv.streamEpoch })
      expect(events(c)).toEqual([{ kind: 'event', seq: 2, event: ev('2') }, { kind: 'event', seq: 3, event: ev('3') }])
      expect(write.mock.calls.filter(([o]) => (o as { type?: unknown } | null)?.type === ev('').type)).toEqual([])
      c.ws.close()
    } finally {
      write.mockRestore()
    }
  })

  it('holds no more than one replay budget of events, and a cursor pushed out gets a resync', async () => {
    const { server: srv, port } = await start(undefined, { replayBudgetBytes: 4_096 })
    for (let i = 0; i < 20; i++) srv.broadcast(ev('z'.repeat(1_000)))
    expect(srv.log.currentSeq).toBe(20)
    expect(srv.log.oldestSeq).toBeGreaterThanOrEqual(17)
    const c = await greet(port, { afterSeq: 1, streamEpoch: srv.streamEpoch })
    expect(c.frames[0]).toMatchObject({ kind: 'hello_ok', resyncRequired: true, currentSeq: 20 })
    expect(events(c)).toEqual([])
    c.ws.close()
  })

  it('keeps the newest event even when it alone is over the replay budget', async () => {
    const { server: srv, port } = await start(undefined, { replayBudgetBytes: 600 })
    srv.broadcast(ev('small'))
    srv.broadcast(ev('x'.repeat(5_000)))
    expect(srv.log.oldestSeq).toBe(2)
    expect(srv.log.currentSeq).toBe(2)
    const c = await greet(port, { afterSeq: 1, streamEpoch: srv.streamEpoch })
    expect(c.frames[0]).toMatchObject({ kind: 'hello_ok', resyncRequired: true, currentSeq: 2 })
    expect(c.ws.readyState).toBe(WebSocket.OPEN)
    c.ws.close()
  })
})

describe('bounded outbound work (#82)', () => {
  it('a peer that stopped reading is cut once its backlog passes the bound; other peers keep receiving', async () => {
    const { server: srv, port } = await start(undefined, { maxBufferedBytes: 256 * 1024 })
    const stalled = connect(port)
    const healthy = connect(port)
    await Promise.all([stalled.open(), healthy.open()])
    for (const c of [stalled, healthy]) c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    await Promise.all([stalled.wait(() => stalled.frames.length > 0), healthy.wait(() => healthy.frames.length > 0)])
    const stalledClosed = stalled.closed()
    const stalledSocket = (stalled.ws as unknown as { _socket: { pause(): void; resume(): void } })._socket
    stalledSocket.pause()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const big = 'y'.repeat(64 * 1024)
    for (let i = 0; i < 200; i++) {
      srv.broadcast(ev(big))
      await new Promise((r) => setImmediate(r))
    }
    expect(errors.mock.calls.some((c) => String(c[0]).includes('stopped reading'))).toBe(true)
    errors.mockRestore()
    await healthy.wait(() => healthy.frames.filter((f) => f.kind === 'event').length === 200, 60_000)
    stalledSocket.resume()
    await expect(stalledClosed).resolves.toBe(1006)
    expect(stalled.frames.filter((f) => f.kind === 'event').length).toBeLessThan(200)
    healthy.ws.close()
  }, 90_000 * SLOW)

  it('a socket that never says hello is closed after the handshake deadline', async () => {
    const { port } = await start(undefined, { handshakeTimeoutMs: 50 })
    const c = connect(port)
    await c.open()
    expect(await c.closed()).toBe(4001)
  })
})

describe('listening', () => {
  it('binds the loopback address only', async () => {
    const { server: srv } = await start()
    const addr = (srv as unknown as { http: { address(): { address: string } } }).http.address()
    expect(addr.address).toBe('127.0.0.1')
  })

  it('a port another program holds is a sentence to read, and the error never escapes as an uncaught one', async () => {
    const { createServer } = await import('node:net')
    const holder = createServer()
    await new Promise<void>((r) => holder.listen(0, '127.0.0.1', () => r()))
    const taken = (holder.address() as { port: number }).port
    const uncaught: unknown[] = []
    const onUncaught = (e: unknown) => void uncaught.push(e)
    process.on('uncaughtException', onUncaught)
    try {
      const busy = new HostServer({ rights: METHOD_RIGHTS, port: taken, token: TOKEN, onRpc: async () => ({}) })
      await expect(busy.listen()).rejects.toThrow(`Port ${taken} is already in use.`)
      await quietFor(50)
      expect(uncaught).toEqual([])
    } finally {
      process.off('uncaughtException', onUncaught)
      holder.close()
    }
  })
})

describe('deterministic shutdown (#82)', () => {
  const closeOutcome = (srv: HostServer) =>
    Promise.race([srv.close().then(() => 'closed'), new Promise((r) => setTimeout(() => r('hung'), 3_000 * SLOW).unref())])

  it('does not wait for a half-sent HTTP request', async () => {
    const { createConnection } = await import('node:net')
    const { server: srv, port } = await start()
    const socket = createConnection({ host: '127.0.0.1', port })
    await new Promise<void>((r) => socket.once('connect', () => r()))
    socket.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n')
    await quietFor(20)
    try {
      const outcome = await closeOutcome(srv)
      expect(outcome).toBe('closed')
    } finally {
      socket.destroy()
      server = null
    }
  })

  it('cuts a peer that never answers the close frame after the grace period', async () => {
    const { server: srv, port } = await start(undefined, { closeGraceMs: 100 })
    const c = connect(port)
    await c.open()
    c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    await c.wait(() => c.frames.length > 0)
    ;(c.ws as unknown as { _socket: { pause(): void } })._socket.pause()
    const outcome = await closeOutcome(srv)
    server = null
    c.ws.terminate()
    expect(outcome).toBe('closed')
  })

  it('a socket that connected but never said hello does not hold close() open', async () => {
    const { server: srv, port } = await start(undefined, { handshakeTimeoutMs: 60_000, closeGraceMs: 100 })
    const c = connect(port)
    await c.open()
    const outcome = await closeOutcome(srv)
    server = null
    c.ws.terminate()
    expect(outcome).toBe('closed')
  })

  it('a second close() is the same shutdown, not a new one', async () => {
    const { server: srv } = await start()
    const first = srv.close()
    expect(srv.close()).toBe(first)
    await first
    server = null
  })
})

describe("a session's credential setting a session (owner 2026-12-11 and 2026-12-12, #2749)", () => {
  it('is refused a change of how its own session or one not below it runs, at the door; one below it, its other calls, and the window are not', async () => {
    const ran: unknown[] = []
    const { port } = await start(
      async (_method, params) => {
        ran.push(params)
        return { ok: true }
      },
      { rightsHost: { followsHub: () => false, updateAtRest: () => false, changeRefused: (caller, target) => !(caller === 'sess-1' && target === 'sess-2') } },
    )
    const as = async (token: string) => {
      const c = connect(port)
      await c.open()
      c.send({ kind: 'hello', token, protocolVersion: PROTOCOL_VERSION })
      await c.wait(() => c.frames.some((f) => f.kind === 'hello_ok'))
      return c
    }
    const own = await as(sessionToken(TOKEN, 'sess-1'))
    const refused = [
      ['agents.updateSettings', { sessionId: 'sess-1', model: 'm' }],
      ['agents.updateSettings', { sessionId: 'sess-1', effort: 'high' }],
      ['agents.updateSettings', { sessionId: 'sess-1', model: null }],
      ['agents.updateSettings', { sessionId: 'sess-1', serviceTier: 'fast' }],
      ['agents.updateSettings', { sessionId: 'sess-1', verbosity: 'low' }],
      ['agents.updateSettings', { sessionId: 'sess-3', model: 'm' }],
      ['agents.switchTool', { sessionId: 'sess-1', tool: 'codex' }],
      ['agents.switchTool', { sessionId: 'sess-3', tool: 'codex' }],
    ] as const
    for (const [i, [method, params]] of refused.entries()) {
      const r = await rpcCall(own, `no${i}`, method, params)
      expect(r.error?.data, `${method} ${JSON.stringify(params)}`).toEqual({ refused: 'rights', rights: 'own' })
      expect(r.error?.message).toContain('only a session above it')
    }
    expect(ran).toEqual([])
    const allowed = [
      [own, 'agents.updateSettings', { sessionId: 'sess-2', model: 'm' }],
      [own, 'agents.switchTool', { sessionId: 'sess-2', tool: 'codex' }],
      [await as(limitedToken(TOKEN)), 'agents.updateSettings', { sessionId: 'sess-1', model: 'm' }],
      [await as(TOKEN), 'agents.updateSettings', { sessionId: 'sess-1', effort: 'high' }],
    ] as const
    for (const [i, [c, method, params]] of allowed.entries()) expect((await rpcCall(c, `ok${i}`, method, params)).ok, JSON.stringify(params)).toBe(true)
    expect(ran).toEqual(allowed.map(([, , params]) => params))
  })
})

describe('a card and the limited credential', () => {
  it('a socket holding the limited credential gets no card’s events, live or replayed: it cannot answer them', async () => {
    const { server: srv, port } = await start()
    const request = { requestId: 'r1', method: 'trash.purge', question: 'Delete?', client: null, session: null, createdAt: 1, expiresAt: 2 }
    const window = connect(port)
    await window.open()
    window.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION })
    await window.wait(() => window.frames.some((f) => f.kind === 'hello_ok'))
    const live = connect(port)
    await live.open()
    live.send({ kind: 'hello', token: limitedToken(TOKEN), protocolVersion: PROTOCOL_VERSION })
    await live.wait(() => live.frames.some((f) => f.kind === 'hello_ok'))
    srv.broadcast({ type: 'host_request', request })
    srv.broadcast({ type: 'host_request_resolved', requestId: 'r1', outcome: 'withdrawn' })
    await window.wait(() => window.frames.filter((f) => f.kind === 'event').length === 2)
    const replayed = connect(port)
    await replayed.open()
    replayed.send({ kind: 'hello', token: limitedToken(TOKEN), protocolVersion: PROTOCOL_VERSION, afterSeq: 0, streamEpoch: srv.streamEpoch })
    await replayed.wait(() => replayed.frames.some((f) => f.kind === 'hello_ok'))
    srv.broadcast({ type: 'session_deleted', sessionId: 'x' } as never)
    for (const c of [live, replayed]) {
      await c.wait(() => c.frames.some((f) => f.kind === 'event'))
      expect(c.frames.filter((f) => f.kind === 'event').map((f) => (f.event as { type: string }).type)).toEqual(['session_deleted'])
    }
    for (const c of [window, live, replayed]) c.ws.close()
  })
})

describe('the mini app names beside the app names (#2868)', () => {
  const changed: NormalizedEvent = { type: 'external_app_state_changed', appId: 'notes', projectId: 'p1' }
  const greeted = async (port: number, hello: object) => {
    const c = connect(port)
    await c.open()
    c.send({ kind: 'hello', token: TOKEN, protocolVersion: PROTOCOL_VERSION, ...hello })
    await c.wait(() => c.frames.length > 0)
    return c
  }
  const events = (c: ReturnType<typeof connect>) => c.frames.filter((f) => f.kind === 'event').map((f) => f.event)

  it('sends an event once to each window, live and replayed, under the name that window knows', async () => {
    const { server, port } = await start()
    const newer = await greeted(port, { shows: [SHOWS_MINIAPP_NAMES] })
    const older = await greeted(port, {})
    expect(newer.frames[0]).toMatchObject({ kind: 'hello_ok', miniappNames: true, takesSecrets: true, takesSignInKey: true })

    server.broadcast(changed)
    server.broadcast(ev('after'))
    for (const c of [newer, older]) await c.wait(() => events(c).length >= 2)
    expect(events(newer)).toEqual([{ ...changed, type: 'miniapp_state_changed' }, ev('after')])
    expect(events(older)).toEqual([changed, ev('after')])

    const streamEpoch = server.streamEpoch
    const newerAgain = await greeted(port, { shows: [SHOWS_MINIAPP_NAMES], afterSeq: 0, streamEpoch })
    const olderAgain = await greeted(port, { afterSeq: 0, streamEpoch })
    for (const c of [newerAgain, olderAgain]) await c.wait(() => events(c).length >= 2)
    expect(events(newerAgain)).toEqual(events(newer))
    expect(events(olderAgain)).toEqual(events(older))
    for (const c of [newer, older, newerAgain, olderAgain]) c.ws.close()
  })

  it('answers a call under both names with the same handler, and refuses both to the limited credential alike', async () => {
    const called: string[] = []
    const { port } = await start(async (method) => {
      called.push(method)
      return {}
    })
    const full = await greeted(port, {})
    await rpcCall(full, 'a', 'apps.remove', {})
    await rpcCall(full, 'b', 'miniapps.remove', {})
    expect(called).toEqual(['apps.remove', 'apps.remove'])

    const limited = await greeted(port, { token: limitedToken(TOKEN) })
    const [old, renamed] = [await rpcCall(limited, 'c', 'apps.remove', {}), await rpcCall(limited, 'd', 'miniapps.remove', {})]
    expect(old.ok).toBe(false)
    expect(renamed.error).toEqual(old.error)
    expect(called).toHaveLength(2)
    for (const c of [full, limited]) c.ws.close()
  })
})
