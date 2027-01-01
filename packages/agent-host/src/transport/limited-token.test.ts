import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket, type RawData } from 'ws'
import { PROTOCOL_VERSION, SHOWS_HOST_REQUESTS, type NormalizedEvent } from '@cc/protocol'
import { HostServer, type RpcContext } from './server.js'
import { CREDENTIAL_FILE_UNREADABLE, credentialProof, hostProof, proofNonce } from './host-proof.js'
import { LAST_READ_KEPT_MS, readCredentialFile, UsedCredentials, usedEvent, verifierOf, type FullCredential, type KeyCredential } from '../lifecycle/serve-credentials.js'
import { isLimitedToken, limitedToken } from './limited-token.js'
import { bridgeToken } from './bridge-token.js'
import { HostRequests } from '../host-requests.js'
import { wire as wireArchive, type ArchiveDeps } from '../sessions/archive/index.js'
import { ARCHIVE_TEXTS } from '../tools/centralu/archive.js'
import { HOUSEKEEPING_TEXTS } from '../tools/centralu/texts.js'
import { sessionToken } from './session-token.js'
import { METHOD_RIGHTS } from '../rpc.js'
import { noModules, noSiblings } from '../sessions/other-modules.test-helpers.js'
import { eventually, quietFor } from '../../../../tooling/test-timing.js'

const ARCHIVE = wireArchive({ host: { archiveTexts: ARCHIVE_TEXTS } as unknown as ArchiveDeps['host'], own: noSiblings, modules: noModules, housekeepingTexts: HOUSEKEEPING_TEXTS })

describe('the limited credential is derived from the token', () => {
  it('matches the vector the keeper is checked against (#1405 slice 4)', () => {
    expect(limitedToken('0123456789abcdef0123456789abcdef')).toBe('ccl1:GCq4ylEN4gVq4i5lDTQIGSQHYNP_K-4C2FBfWGM0JAc')
    expect(limitedToken('test-token')).toBe('ccl1:bRS_kvn-WzK4GDYf6ToAgbG5AzPQaLMW5Y7NtD5nhdM')
  })

  it("is only its own token's: not another token's, not a bridge credential, not the token itself", () => {
    expect(isLimitedToken('a', limitedToken('a'))).toBe(true)
    expect(isLimitedToken('a', limitedToken('b'))).toBe(false)
    expect(isLimitedToken('a', bridgeToken('a', 's1'))).toBe(false)
    expect(isLimitedToken('a', 'a')).toBe(false)
    expect(isLimitedToken('a', `${limitedToken('a')}x`)).toBe(false)
    expect(limitedToken('a')).not.toContain('a:')
  })
})

const TOKEN = 'test-token'
let server: HostServer | null = null

afterEach(async () => {
  await server?.close()
  server = null
})

type Call = { method: string; params: unknown; ctx: RpcContext | undefined }

async function start() {
  const calls: Call[] = []
  server = new HostServer({ rights: METHOD_RIGHTS,
    port: 0,
    token: TOKEN,
    onRpc: async (method, params, ctx) => {
      calls.push({ method, params, ctx })
      return { ok: true }
    },
  })
  const port = await server.listen()
  return { srv: server, port, calls }
}

const text = (d: RawData) => (Buffer.isBuffer(d) ? d : Array.isArray(d) ? Buffer.concat(d) : Buffer.from(d)).toString('utf8')

async function hello(port: number, token: string, extra: Record<string, unknown> = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  const frames: Record<string, unknown>[] = []
  ws.on('message', (d) => frames.push(JSON.parse(text(d))))
  let reason = ''
  const closed = new Promise<number>((r) => ws.on('close', (code, why) => ((reason = String(why)), r(code))))
  await new Promise<void>((r) => ws.on('open', () => r()))
  ws.send(JSON.stringify({ kind: 'hello', token, protocolVersion: PROTOCOL_VERSION, ...extra }))
  let n = 0
  const call = async (method: string, params: unknown = {}) => {
    const id = `c${++n}`
    ws.send(JSON.stringify({ kind: 'rpc', id, method, params }))
    await eventually(() => frames.some((f) => f.kind === 'res' && f.id === id))
    return frames.find((f) => f.kind === 'res' && f.id === id) as { ok: boolean; error?: { code: string; message: string; data?: unknown } }
  }
  return { ws, frames, closed, wait: eventually, call, reason: () => reason }
}

const ev = (sessionId: string): NormalizedEvent => ({ type: 'turn_started', sessionId, turnId: 't1' }) as unknown as NormalizedEvent

const ORCHESTRATION: [string, unknown][] = [
  ['agents.createSession', { projectId: 'p1', cwd: 'C:/work/p1', tool: 'claude' }],
  ['agents.send', { sessionId: 's1', text: 'hi' }],
  ['sessions.rename', { sessionId: 's1', name: 'n' }],
  ['sessions.list', {}],
  ['agents.listExternalSessions', { projectId: 'p1', tool: 'claude' }],
  ['agents.setSleepPolicy', { policy: { idleMinutes: 30 } }],
  ['prefs.set', { patch: { textSize: 1.1, sleepAfterMinutes: 30, updateAgentClis: false } }],
  ['agents.setAutoApplyVersions', { enabled: false }],
  ['trash.list', {}],
]

const REFUSED: [string, unknown, string][] = [
  ['trash.purge', { sessionId: 'm1.s1' }, 'asks'],
  ['trash.deleteWorktree', { sessionId: 's1' }, 'asks'],
  ['trash.purgeRuns', { runIds: ['r1'] }, 'asks'],
  ['trash.purgeSubagentSteps', { sessionId: 's1' }, 'asks'],
  ['agents.deleteSession', { sessionId: 's1' }, 'asks'],
  ['projects.setTrusted', { projectId: 'p1', trusted: true }, 'asks'],
  ['prefs.set', { patch: { textSize: 1.1, sleepAfterMinutes: 30, updateAgentClis: true } }, 'asks'],
  ['agents.setAutoApplyVersions', { enabled: true }, 'asks'],
  ['agents.updateSettings', { sessionId: 's1', by: 'assistant' }, 'asks'],
  ['agents.createSession', { projectId: 'p1', tool: 'claude', fromHub: { callerPreset: 'auto' } }, 'asks'],
  ['agents.createSession', { projectId: 'p1', tool: 'claude', handoff: { from: 'n', note: 'n', fromSessionId: 's1' } }, 'asks'],
  ['updates.reportApply', { requestId: 'r', ticket: 't', state: 'failed' }, 'window'],
  ['agents.respondApproval', { sessionId: 's1', requestId: 'r', decision: 'allow' }, 'window'],
  ['workspace.save', {}, 'window'],
  ['sessions.markRead', { sessionId: 's1', seq: 1, at: 1 }, 'window'],
  ['host.hubOffer', { hub: { id: 'h', name: 'h' } }, 'link'],
  ['host.appCall', { call: 'c', session: 'h1', projectId: 'p1', appId: 'board', tool: 'peek', args: {}, waitMs: 1000 }, 'link'],
  ['places.make', { project: { id: 'p1', name: 'app' }, git: 'https://github.com/me/app.git', branch: 'b', machine: 'm1' }, 'link'],
  ['assistant.tool', { sessionId: 's1', name: 'empty_trash', args: {} }, 'bridge'],
  ['no.such.method', {}, 'unknown'],
]

describe('a connection holding the limited credential (#1405)', () => {
  it("is accepted at hello and runs the owner's orchestration calls, which the handler sees as limited", async () => {
    const { port, calls } = await start()
    const c = await hello(port, limitedToken(TOKEN))
    await c.wait(() => c.frames.some((f) => f.kind === 'hello_ok'))
    for (const [method, params] of ORCHESTRATION) expect(await c.call(method, params)).toMatchObject({ ok: true })
    expect(calls.map((x) => x.method)).toEqual(ORCHESTRATION.map(([m]) => m))
    expect(calls.every((x) => x.ctx?.rights === 'limited')).toBe(true)
    c.ws.close()
  })

  it('is refused every call that cannot be undone or is not its own, before the handler (and so before any relay to a linked machine)', async () => {
    const { port, calls } = await start()
    const c = await hello(port, limitedToken(TOKEN))
    for (const [method, params, rights] of REFUSED) {
      const res = await c.call(method, params)
      expect(res.ok, method).toBe(false)
      expect(res.error?.data, method).toEqual({ refused: 'rights', rights })
      expect(res.error?.code).toBe('internal')
    }
    expect(calls).toEqual([])
    expect(await c.call('sessions.list')).toMatchObject({ ok: true })
    c.ws.close()
  })

  it('changes nothing for the token: the same calls reach the handler as full', async () => {
    const { port, calls } = await start()
    const c = await hello(port, TOKEN)
    for (const [method, params] of REFUSED) expect(await c.call(method, params), method).toMatchObject({ ok: true })
    expect(calls.map((x) => x.method)).toEqual(REFUSED.map(([m]) => m))
    expect(calls.every((x) => x.ctx?.rights === 'full')).toBe(true)
    c.ws.close()
  })

  it('gets the replay and the broadcast like a window: it is a client, unlike a bridge', async () => {
    const { srv, port } = await start()
    srv.broadcast(ev('before'))
    const c = await hello(port, limitedToken(TOKEN))
    await c.wait(() => c.frames.some((f) => f.kind === 'event'))
    srv.broadcast(ev('after'))
    await c.wait(() => c.frames.filter((f) => f.kind === 'event').length === 2)
    c.ws.close()
  })

  it("does not answer the host's own calls: the reverse direction is a hub's, which holds the token", async () => {
    const { srv, port, calls } = await start()
    const c = await hello(port, limitedToken(TOKEN))
    await c.call('sessions.list')
    const client = calls[0]!.ctx!.client
    const pending = expect(srv.call(client, 'hub.projects', {}, { timeoutMs: 1500 })).rejects.toThrow(/did not answer/)
    await c.wait(() => c.frames.some((f) => f.kind === 'rpc'))
    const asked = c.frames.find((f) => f.kind === 'rpc') as { id: string }
    c.ws.send(JSON.stringify({ kind: 'res', id: asked.id, ok: true, result: { projects: [] } }))
    c.ws.send(JSON.stringify({ kind: 'res', id: asked.id, ok: 'not a boolean' }))
    await pending
    c.ws.close()
  })

  it('a credential derived from another token is refused at hello', async () => {
    const { port } = await start()
    const c = await hello(port, limitedToken('another-token'))
    expect(await c.closed).toBe(4001)
  })
})

describe("a limited machines.update reads the host's state (#1508)", () => {
  it('runs when the host says the machine follows the hub, and is refused as asks otherwise, or by a server given no host state', async () => {
    const follows = new Set(['m1'])
    const calls: Call[] = []
    server = new HostServer({ rights: METHOD_RIGHTS,
      port: 0,
      token: TOKEN,
      onRpc: async (method, params, ctx) => {
        calls.push({ method, params, ctx })
        return { ok: true }
      },
      rightsHost: { followsHub: (id) => follows.has(id), updateAtRest: () => false, changeRefused: () => true, ordinarySession: () => true },
    })
    const script = await hello(await server.listen(), limitedToken(TOKEN))
    expect((await script.call('machines.update', { machineId: 'm1' })).ok).toBe(true)
    expect((await script.call('machines.update', { machineId: 'm1', when: 'now' })).error?.data).toEqual({ refused: 'rights', rights: 'asks' })
    expect((await script.call('machines.update', { machineId: 'm2' })).error?.data).toEqual({ refused: 'rights', rights: 'asks' })
    follows.delete('m1')
    expect((await script.call('machines.update', { machineId: 'm1' })).error?.data).toEqual({ refused: 'rights', rights: 'asks' })
    expect(calls.map((c) => [c.method, c.params, c.ctx?.rights, c.ctx?.covered])).toEqual([['machines.update', { machineId: 'm1' }, 'limited', true]])
    await server.close()
    const bare = await start()
    const other = await hello(bare.port, limitedToken(TOKEN))
    expect((await other.call('machines.update', { machineId: 'm1' })).error?.data).toEqual({ refused: 'rights', rights: 'asks' })
  })
})

describe("a limited updates.apply reads the host's state (#1509)", () => {
  it('runs when the host is at rest, asks otherwise, and tells the handler it went uncarded', async () => {
    let atRest = true
    const calls: Call[] = []
    server = new HostServer({ rights: METHOD_RIGHTS,
      port: 0,
      token: TOKEN,
      onRpc: async (method, params, ctx) => {
        calls.push({ method, params, ctx })
        return { ok: true }
      },
      rightsHost: { followsHub: () => false, updateAtRest: () => atRest, changeRefused: () => true, ordinarySession: () => true },
    })
    const script = await hello(await server.listen(), limitedToken(TOKEN))
    expect((await script.call('updates.apply', {})).ok).toBe(true)
    atRest = false
    expect((await script.call('updates.apply', {})).error?.data).toEqual({ refused: 'rights', rights: 'asks' })
    expect(calls.map((c) => [c.method, c.ctx?.rights, c.ctx?.covered])).toEqual([['updates.apply', 'limited', true]])
    await server.close()
    const bare = await start()
    const other = await hello(bare.port, limitedToken(TOKEN))
    expect((await other.call('updates.apply', {})).error?.data).toEqual({ refused: 'rights', rights: 'asks' })
  })
})

describe('a limited call that asks the person, over the sockets (#1405 slice 3)', () => {
  async function startWithRequests() {
    const purged: string[] = []
    const requests: HostRequests = new HostRequests({
      emit: (e) => srv.broadcast(e),
      trashFlow: (ask, rpc) => ARCHIVE.asking(ask, rpc),
      canShow: () => srv.showsHostRequests(),
      rpc: async (method, params) => {
        if (method === 'trash.list') return { sessions: [{ id: 's1', name: 'Fix the parser', tool: 'claude', project: null, deletedAt: 1, messages: 2, bytes: 10, conversationFile: 'keep' }], runs: [], bytes: 10 }
        if (method === 'trash.purge') purged.push((params as { sessionId: string }).sessionId)
        return { ok: true }
      },
    })
    const srv: HostServer = new HostServer({ rights: METHOD_RIGHTS,
      port: 0,
      token: TOKEN,
      onRpc: async (method, params) => {
        if (method === 'requests.list') return requests.list()
        if (method === 'requests.answer') {
          const a = params as { requestId: string; decision: 'allow' | 'deny' }
          return { ok: requests.answer(a.requestId, a.decision) }
        }
        return { ok: true }
      },
      onAsk: (method, params, from, signal) => requests.ask(method, params, from, signal),
    })
    server = srv
    const port = await srv.listen()
    return { srv, port, purged, requests }
  }

  async function windowHello(port: number, shows: string[] | undefined, token = TOKEN) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`)
    const frames: Record<string, unknown>[] = []
    ws.on('message', (d) => frames.push(JSON.parse(text(d))))
    await new Promise<void>((r) => ws.on('open', () => r()))
    ws.send(JSON.stringify({ kind: 'hello', token, protocolVersion: PROTOCOL_VERSION, ...(shows ? { shows } : {}) }))
    await eventually(() => frames.some((f) => f.kind === 'hello_ok'))
    return { ws, frames, wait: eventually }
  }

  function send(c: { ws: WebSocket; frames: Record<string, unknown>[] }, id: string, method: string, params: unknown) {
    c.ws.send(JSON.stringify({ kind: 'rpc', id, method, params }))
    return async () => {
      await eventually(() => c.frames.some((f) => f.kind === 'res' && f.id === id))
      return c.frames.find((f) => f.kind === 'res' && f.id === id) as { ok: boolean; result?: unknown; error?: { message: string; data?: { refused?: string } } }
    }
  }

  it('is refused at once while no window that shows host requests holds the token: a window from before, or a hub, does not count', async () => {
    const { port, purged } = await startWithRequests()
    await windowHello(port, undefined)
    const script = await hello(port, limitedToken(TOKEN))
    const res = await script.call('trash.purge', { sessionId: 's1' })
    expect(res.ok).toBe(false)
    expect(res.error?.data).toEqual({ refused: 'no_window' })
    expect(purged).toEqual([])
  })

  it('waits for the window: the card reaches it, its Allow runs the call, and the program gets the answer', async () => {
    const { port, purged } = await startWithRequests()
    const win = await windowHello(port, ['host_requests'])
    const script = await hello(port, limitedToken(TOKEN), { client: '  host-rpc \u202e script that names itself at length, past what a card shows of it  ' })
    const answer = send(script, 'p', 'trash.purge', { sessionId: 's1' })
    await win.wait(() => win.frames.some((f) => f.kind === 'event' && (f.event as NormalizedEvent).type === 'host_request'))
    const raised = win.frames.find((f) => f.kind === 'event' && (f.event as NormalizedEvent).type === 'host_request')!.event as { request: { requestId: string; question: string; client: string | null } }
    expect(raised.request.question).toContain('"Fix the parser"')
    expect(raised.request.client).toBe('"host-rpc \\u202e script that names itself at length, past what a c"')
    const self = await script.call('requests.answer', { requestId: raised.request.requestId, decision: 'allow' })
    expect(self.error?.data).toEqual({ refused: 'rights', rights: 'window' })
    expect(purged).toEqual([])
    win.ws.send(JSON.stringify({ kind: 'rpc', id: 'a', method: 'requests.answer', params: { requestId: raised.request.requestId, decision: 'allow' } }))
    expect(await answer()).toMatchObject({ ok: true, result: { ok: true } })
    expect(purged).toEqual(['s1'])
  })

  it('lists the waiting cards to the window only: another program is refused their parameters (#2581)', async () => {
    const { port, requests } = await startWithRequests()
    const win = await windowHello(port, ['host_requests'])
    const script = await hello(port, limitedToken(TOKEN))
    send(script, 'p', 'trash.purge', { sessionId: 's1' })
    await win.wait(() => requests.list().length === 1)
    const other = await hello(port, limitedToken(TOKEN))
    expect((await other.call('requests.list', {})).error?.data).toEqual({ refused: 'rights', rights: 'window' })
    const listed = await send(win, 'l', 'requests.list', {})()
    expect(listed.result).toEqual(requests.list())
    expect(listed.result).toHaveLength(1)
  })

  it('is withdrawn when the program disconnects: the window hears it, and nothing runs', async () => {
    const { port, purged, requests } = await startWithRequests()
    const win = await windowHello(port, ['host_requests'])
    const script = await hello(port, limitedToken(TOKEN))
    send(script, 'p', 'trash.purge', { sessionId: 's1' })
    await win.wait(() => requests.list().length === 1)
    script.ws.close()
    await win.wait(() => win.frames.some((f) => f.kind === 'event' && (f.event as { type: string; outcome?: string }).outcome === 'withdrawn'))
    expect(requests.list()).toEqual([])
    expect(purged).toEqual([])
  })

  it('stops counting a window once it is gone', async () => {
    const { srv, port } = await startWithRequests()
    const win = await windowHello(port, ['host_requests'])
    expect(srv.showsHostRequests()).toBe(true)
    win.ws.close()
    await win.wait(() => !srv.showsHostRequests())
    await windowHello(port, ['host_requests'], limitedToken(TOKEN))
    expect(srv.showsHostRequests()).toBe(false)
  })
})

const SERVE_KEY = 'k'.repeat(43)
const SERVE_HUB = 'h'.repeat(43)
const SERVE_WINDOW = 'w'.repeat(43)
const serveEntry = (id: string, token: string) => ({ id, label: id, verifier: verifierOf(token), created: 1 })

async function serveHost(full: object[], opts: { credentialSweepMs?: number; path?: string; now?: () => number } = {}) {
  let file: string | null = ''
  let denied = false
  let reads = 0
  const write = (entries: object[]) => (file = JSON.stringify({ v: 2, key: SERVE_KEY, port: null, full: entries }))
  const remove = () => (file = null)
  const deny = (on = true) => (denied = on)
  const read = () => {
    reads++
    if (denied) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
    if (file === null) throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
    return file
  }
  write(full)
  const path = opts.path ?? 'serve.json'
  server = new HostServer({ rights: METHOD_RIGHTS,
    port: 0,
    token: SERVE_KEY,
    fullCredentials: () => readCredentialFile(path, read, () => {}, opts.now),
    ...(opts.credentialSweepMs ? { credentialSweepMs: opts.credentialSweepMs } : {}),
    onRpc: async () => ({ ok: true }),
  })
  const port = await server.listen()
  const readAgain = () => {
    const before = reads
    return eventually(() => reads > before)
  }
  return { port, write, remove, deny, readAgain }
}

async function serveExchange(port: number, first: object): Promise<{ frames: Record<string, unknown>[]; closed: number | null }> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  const frames: Record<string, unknown>[] = []
  let closed: number | null = null
  ws.on('message', (d) => frames.push(JSON.parse(text(d))))
  ws.on('close', (code) => (closed = code))
  await new Promise<void>((r) => ws.on('open', () => r()))
  ws.send(JSON.stringify(first))
  await eventually(() => frames.length > 0 || closed !== null)
  ws.close()
  return { frames, closed }
}

const serveHello = (port: number, token: string) => serveExchange(port, { kind: 'hello', token, protocolVersion: PROTOCOL_VERSION })

describe('a centralu serve host takes as full only the credentials serve.json names (#1405)', () => {
  it('lets a paired credential in, not the key it was handed, and the limited credential as a client', async () => {
    const { port } = await serveHost([serveEntry('aaaaaaaa', SERVE_HUB)])
    expect((await serveHello(port, SERVE_HUB)).frames[0]).toMatchObject({ kind: 'hello_ok' })
    expect((await serveHello(port, SERVE_KEY)).closed).toBe(4001)
    expect((await serveHello(port, limitedToken(SERVE_KEY))).frames[0]).toMatchObject({ kind: 'hello_ok' })
  })

  it('keeps out an entry written by hand that nothing would list: no label, or an id --revoke does not take', async () => {
    const { port, write } = await serveHost([{ id: 'aaaaaaaa', verifier: verifierOf(SERVE_HUB), created: 1 }])
    expect((await serveHello(port, SERVE_HUB)).closed).toBe(4001)
    write([{ id: 'zz', label: 'hand', verifier: verifierOf(SERVE_HUB), created: 1 }])
    expect((await serveHello(port, SERVE_HUB)).closed).toBe(4001)
    write([serveEntry('aaaaaaaa', SERVE_HUB)])
    expect((await serveHello(port, SERVE_HUB)).frames[0]).toMatchObject({ kind: 'hello_ok' })
  })

  it('reads the file at each hello: a pairing lets the next one in, a revocation keeps it out', async () => {
    const { port, write } = await serveHost([serveEntry('aaaaaaaa', SERVE_HUB)])
    expect((await serveHello(port, SERVE_WINDOW)).closed).toBe(4001)
    write([serveEntry('aaaaaaaa', SERVE_HUB), serveEntry('bbbbbbbb', SERVE_WINDOW)])
    expect((await serveHello(port, SERVE_WINDOW)).frames[0]).toMatchObject({ kind: 'hello_ok' })
    write([serveEntry('bbbbbbbb', SERVE_WINDOW)])
    expect((await serveHello(port, SERVE_HUB)).closed).toBe(4001)
  })

  it("proves under the named credential's verifier, which only its holder can check, and under the key otherwise", async () => {
    const { port } = await serveHost([serveEntry('aaaaaaaa', SERVE_HUB)])
    const nonce = proofNonce()
    const named = (await serveExchange(port, { kind: 'prove', nonce, credential: 'aaaaaaaa' })).frames[0] as { mac: string }
    expect(named.mac).toBe(credentialProof(verifierOf(SERVE_HUB), nonce))
    const plain = (await serveExchange(port, { kind: 'prove', nonce })).frames[0] as { mac: string }
    expect(plain.mac).toBe(hostProof(SERVE_KEY, nonce))
    const unknown = (await serveExchange(port, { kind: 'prove', nonce, credential: 'cccccccc' })).frames[0] as { mac: string }
    expect(unknown.mac).toBe(hostProof(SERVE_KEY, nonce))
  })

  it('closes a socket already in with a credential once it is revoked, and leaves the others', async () => {
    const { port, write } = await serveHost([serveEntry('aaaaaaaa', SERVE_HUB), serveEntry('bbbbbbbb', SERVE_WINDOW)], { credentialSweepMs: 20, path: 'revoked.json' })
    const hub = await hello(port, SERVE_HUB)
    const win = await hello(port, SERVE_WINDOW)
    const limited = await hello(port, limitedToken(SERVE_KEY))
    await hub.wait(() => [hub, win, limited].every((c) => c.frames.some((f) => f.kind === 'hello_ok')))
    write([serveEntry('bbbbbbbb', SERVE_WINDOW)])
    expect(await hub.closed).toBe(4001)
    await quietFor(100)
    expect((await win.call('x')).ok).toBe(true)
    expect(limited.ws.readyState).toBe(WebSocket.OPEN)
  })

  it('closes it at the next hello too, before any sweep', async () => {
    const { port, write } = await serveHost([serveEntry('aaaaaaaa', SERVE_HUB), serveEntry('bbbbbbbb', SERVE_WINDOW)], { credentialSweepMs: 3_600_000, path: 'hello.json' })
    const hub = await hello(port, SERVE_HUB)
    await hub.wait(() => hub.frames.some((f) => f.kind === 'hello_ok'))
    write([serveEntry('bbbbbbbb', SERVE_WINDOW)])
    expect((await serveHello(port, SERVE_WINDOW)).frames[0]).toMatchObject({ kind: 'hello_ok' })
    expect(await hub.closed).toBe(4001)
  })

  it('closes every full socket when serve.json is moved aside (#1405 review)', async () => {
    const { port, remove } = await serveHost([serveEntry('aaaaaaaa', SERVE_HUB)], { credentialSweepMs: 20, path: 'moved.json' })
    const hub = await hello(port, SERVE_HUB)
    await hub.wait(() => hub.frames.some((f) => f.kind === 'hello_ok'))
    remove()
    expect(await hub.closed).toBe(4001)
    expect((await serveHello(port, SERVE_HUB)).closed).toBe(4001)
  })

  it('refuses a new full hello at once while serve.json cannot be read, and closes the open ones after a few seconds as unreadable, not withdrawn', async () => {
    let t = 1_000_000
    const { port, write, deny, readAgain } = await serveHost([serveEntry('aaaaaaaa', SERVE_HUB)], { credentialSweepMs: 20, path: 'denied.json', now: () => t })
    const hub = await hello(port, SERVE_HUB)
    await hub.wait(() => hub.frames.some((f) => f.kind === 'hello_ok'))
    write([serveEntry('aaaaaaaa', SERVE_HUB), serveEntry('bbbbbbbb', SERVE_WINDOW)])
    await readAgain()
    deny()
    const fresh = await hello(port, SERVE_WINDOW)
    expect(await fresh.closed).toBe(4001)
    expect(fresh.reason()).toBe(CREDENTIAL_FILE_UNREADABLE)
    await quietFor(100)
    expect(hub.ws.readyState).toBe(WebSocket.OPEN)
    expect((await serveHello(port, limitedToken(SERVE_KEY))).frames[0]).toMatchObject({ kind: 'hello_ok' })
    t += LAST_READ_KEPT_MS + 1
    expect(await hub.closed).toBe(4001)
    expect(hub.reason()).toBe(CREDENTIAL_FILE_UNREADABLE)
    deny(false)
    expect((await serveHello(port, SERVE_WINDOW)).frames[0]).toMatchObject({ kind: 'hello_ok' })
  })
})

describe("a session's credential at hello (#1405 slice 6)", () => {
  const SID = '0f8fad5b-d9cb-469f-a165-70867728950e'

  async function startKnowing(known: string[]) {
    const calls: Call[] = []
    let asked: { client: string | null; session?: string } | null = null
    server = new HostServer({ rights: METHOD_RIGHTS,
      port: 0,
      token: TOKEN,
      knowsSession: (id) => known.includes(id),
      onRpc: async (method, params, ctx) => {
        calls.push({ method, params, ctx })
        return { ok: true }
      },
      onAsk: async (_m, _p, from) => {
        asked = from
        return { ok: true }
      },
    })
    const port = await server.listen()
    return { port, calls, asked: () => asked }
  }

  it("has the limited credential's rights, and says its session to the handler and to a card", async () => {
    const { port, calls, asked } = await startKnowing([SID])
    const c = await hello(port, sessionToken(TOKEN, SID))
    expect(await c.call('sessions.list')).toMatchObject({ ok: true })
    expect(calls[0]!.ctx).toMatchObject({ rights: 'limited', session: SID })
    expect((await c.call('agents.respondApproval', {})).error?.data).toEqual({ refused: 'rights', rights: 'window' })
    await c.call('trash.purge', { sessionId: SID })
    expect(asked()).toMatchObject({ session: SID })
    c.ws.close()
  })

  it("is refused at hello when it names a session this host does not have", async () => {
    const { port } = await startKnowing([])
    expect(await (await hello(port, sessionToken(TOKEN, SID))).closed).toBe(4001)
  })
})

const REPORT_KEY = 'k'.repeat(43)
const REPORT_HUB = 'h'.repeat(43)
const REPORT_OTHER = 'o'.repeat(43)
const REPORT_WINDOW = 'w'.repeat(43)
const reportEntry = (id: string, label: string, token: string) => ({ id, label, verifier: verifierOf(token), created: 1 })

const sockets: WebSocket[] = []
afterEach(() => {
  for (const ws of sockets.splice(0)) ws.terminate()
})

async function reportHost(o: { record?: (c: FullCredential | KeyCredential) => void } = {}) {
  const file = JSON.stringify({ v: 2, key: REPORT_KEY, port: null, full: [reportEntry('aaaaaaaa', 'hub:test-0123abcd', REPORT_HUB), reportEntry('bbbbbbbb', 'agent-script', REPORT_OTHER), reportEntry('cccccccc', 'window', REPORT_WINDOW)] })
  const used = new UsedCredentials()
  const written: string[] = []
  const hubs = { told: 0 }
  const inWindow: boolean[] = []
  const host = new HostServer({ rights: METHOD_RIGHTS,
    port: 0,
    token: REPORT_KEY,
    fullCredentials: () => readCredentialFile('serve.json', () => file, () => {}),
    onFullHello: (c) => {
      o.record?.(c)
      const first = used.saw(c)
      if (!first) return
      written.push(c.id)
      host.tellHubs(usedEvent(first))
      hubs.told++
    },
    onRpc: async (_method, _params, ctx) => void inWindow.push(ctx!.window === true),
  })
  server = host
  const port = await host.listen()
  return { port, written, used, hubs, host, inWindow }
}

async function reportConnect(port: number, token: string, extra: Record<string, unknown> = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  sockets.push(ws)
  const frames: Record<string, any>[] = []
  let closed: number | null = null
  ws.on('message', (d) => frames.push(JSON.parse(text(d))))
  ws.on('close', (code) => (closed = code))
  await new Promise<void>((r) => ws.on('open', () => r()))
  ws.send(JSON.stringify({ kind: 'hello', token, protocolVersion: PROTOCOL_VERSION, ...extra }))
  await eventually(() => frames.some((f) => f.kind === 'hello_ok') || closed !== null)
  return { ws, frames, closed: () => closed, told: () => frames.filter((f) => f.kind === 'event' && f.event.type === 'host_credential_used').map((f) => f.event.credential.id as string) }
}

const reportSettle = () => quietFor(150)

describe('a tab whose window holds a listed credential', () => {
  it('is let in while the credential is listed, and leaves with it', async () => {
    let listed = [reportEntry('cccccccc', 'window', REPORT_WINDOW)]
    let client = 0
    let locked = false
    const read = () => {
      if (locked) throw Object.assign(new Error('locked'), { code: 'EACCES' })
      return JSON.stringify({ v: 2, key: REPORT_KEY, port: null, full: listed })
    }
    const host = new HostServer({ rights: METHOD_RIGHTS,
      port: 0,
      token: REPORT_KEY,
      credentialSweepMs: 20,
      fullCredentials: () => readCredentialFile('serve.json', read, () => {}),
      onRpc: async (_method, _params, ctx) => { client = ctx!.client; return {} },
    })
    server = host
    const port = await host.listen()
    const shows = [SHOWS_HOST_REQUESTS]
    const window = await reportConnect(port, REPORT_WINDOW, { shows })
    window.ws.send(JSON.stringify({ kind: 'rpc', id: '1', method: 'projects.list', params: {} }))
    await eventually(() => client !== 0)
    const code = new URLSearchParams(host.openTab(client)).get('code')!
    const token = `${code}.${'k'.repeat(44)}`

    const tab = await reportConnect(port, token, { shows })
    expect(tab.frames[0]).toMatchObject({ kind: 'hello_ok' })
    expect(tab.frames[0]).not.toHaveProperty('rights')

    locked = true
    expect((await reportConnect(port, token, { shows })).closed()).toBe(4001)
    locked = false
    expect((await reportConnect(port, token, { shows })).frames[0]).toMatchObject({ kind: 'hello_ok' })

    listed = []
    await eventually(() => tab.closed() !== null && window.closed() !== null)
    expect((await reportConnect(port, token, { shows })).closed()).toBe(4001)
  })

  it('is not opened for a linked machine, which counts as no window whatever its hello says it shows', async () => {
    const h = await reportHost()
    const call = async (token: string) => {
      const { ws, frames } = await reportConnect(h.port, token, { shows: [SHOWS_HOST_REQUESTS] })
      ws.send(JSON.stringify({ kind: 'rpc', id: '1', method: 'programs.list', params: {} }))
      await eventually(() => frames.some((f) => f.kind === 'res'))
    }
    await call(REPORT_HUB)
    expect(() => h.host.openTab(1)).toThrow('Only a Centralu window')
    expect(h.host.showsHostRequests()).toBe(false)
    await call(REPORT_WINDOW)
    expect(h.host.openTab(2)).toContain('code=')
    expect(h.inWindow).toEqual([false, true])
  })
})

describe('a full hello, reported as it is let in (#1712)', () => {
  it('tells a hub linked to the host at once, and no window or limited caller', async () => {
    const h = await reportHost()
    const hub = await reportConnect(h.port, REPORT_HUB)
    const window = await reportConnect(h.port, REPORT_WINDOW)
    const limited = await reportConnect(h.port, limitedToken(REPORT_KEY))
    await eventually(() => hub.told().includes('cccccccc'))
    const before = hub.told().length
    const script = await reportConnect(h.port, REPORT_OTHER)
    expect(script.frames.some((f) => f.kind === 'hello_ok')).toBe(true)
    await reportSettle()
    expect(hub.told().slice(before)).toEqual(['bbbbbbbb'])
    expect(window.told()).toEqual([])
    expect(limited.told()).toEqual([])
    await reportConnect(h.port, REPORT_OTHER)
    await reportSettle()
    expect(hub.told().slice(before)).toEqual(['bbbbbbbb'])
  })

  it('records it before the socket is let in, also when no hub is linked', async () => {
    let probed = false
    const h = await reportHost({
      record: (c) => {
        if (c.id !== 'aaaaaaaa') return
        probed = true
        h.host.tellHubs({ type: 'host_credential_used', credential: { id: 'dddddddd', label: 'probe', created: 1, replaced: false, nonce: 'cHJvYmVub25jZQ', check: 'x' } } as never)
      },
    })
    const hub = await reportConnect(h.port, REPORT_HUB, { afterSeq: 1_000_000 })
    await reportSettle()
    expect(probed).toBe(true)
    expect(hub.frames.some((f) => f.kind === 'hello_ok')).toBe(true)
    expect(hub.told()).not.toContain('dddddddd')
    const window = await reportConnect(h.port, REPORT_WINDOW)
    expect(window.frames.some((f) => f.kind === 'hello_ok')).toBe(true)
    expect(h.written).toEqual(['aaaaaaaa', 'cccccccc'])
    expect(h.used.gone([])).toHaveLength(2)
  })

  it('lets a hello in with the hub’s link down as it does with it up: the hub is never waited on', async () => {
    const h = await reportHost()
    const hub = await reportConnect(h.port, REPORT_HUB)
    hub.ws.pause()
    const t0 = Date.now()
    const script = await reportConnect(h.port, REPORT_OTHER)
    expect(script.frames.some((f) => f.kind === 'hello_ok')).toBe(true)
    expect(Date.now() - t0).toBeLessThan(3000)
    hub.ws.terminate()
    const window = await reportConnect(h.port, REPORT_WINDOW)
    expect(window.frames.some((f) => f.kind === 'hello_ok')).toBe(true)
    expect(h.written).toEqual(['aaaaaaaa', 'bbbbbbbb', 'cccccccc'])
  })

  it('lets the hello in when recording it throws', async () => {
    const h = await reportHost({
      record: () => {
        throw new Error('disk full')
      },
    })
    const script = await reportConnect(h.port, REPORT_OTHER)
    expect(script.frames.some((f) => f.kind === 'hello_ok')).toBe(true)
  })

  it('reports no hello that is refused: a wrong credential, or a protocol it cannot serve', async () => {
    const h = await reportHost()
    expect((await reportConnect(h.port, 'x'.repeat(43))).closed()).toBe(4001)
    await reportConnect(h.port, REPORT_OTHER, { protocolVersion: PROTOCOL_VERSION + 1 })
    expect(h.written).toEqual([])
    const hub = await reportConnect(h.port, REPORT_HUB)
    await reportConnect(h.port, REPORT_OTHER)
    await eventually(() => hub.told().includes('bbbbbbbb'))
    expect(h.written).toEqual(['aaaaaaaa', 'bbbbbbbb'])
    expect(hub.told()).toContain('bbbbbbbb')
  })

  it('replays it to a hub’s link asking for what it missed, and to no window', async () => {
    const h = await reportHost()
    await reportConnect(h.port, REPORT_OTHER)
    const late = await reportConnect(h.port, REPORT_HUB)
    await eventually(() => late.told().includes('bbbbbbbb'))
    expect(late.told()).toEqual(expect.arrayContaining(['bbbbbbbb']))
  })
})
