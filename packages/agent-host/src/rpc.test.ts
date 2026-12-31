import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAIL_SECRET_MAX_CHARS, RpcMethods } from '@cc/protocol'
import { createRpcHandler, METHOD_RIGHTS } from './rpc.js'
import { Store } from './dev-services/store.js'
import { seedSession } from './links/links-world.test-helpers.js'
import { realOs } from './os/real.js'
import { removeTree, tempRoot } from './temp-dir.test-helpers.js'
import { limitedRefusal } from './transport/method-rights.js'
import { ToolSignIns } from './tool-sign-ins.js'
import { Drain, DrainCut } from './drain.js'
import { createStopGate } from './lifecycle/stop-gate.js'
import { testHost, type TestHost } from './test-host.js'
import { eventually, quietFor } from '../../../tooling/test-timing.js'

const NO_HOST = { preferences: {}, toolRegistry: { detect: (a: { detect: () => unknown }) => a.detect() } } as unknown as TestHost

describe('the declarations', () => {
  const src = fileURLToPath(new URL('.', import.meta.url))
  const read = (f: string) => readFileSync(join(src, f), 'utf8')
  const declaring = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .filter((f) => read(f).includes('  declare('))

  it('takes no whole bag: each declaration file names what its handlers reach of the host', () => {
    expect(declaring.length).toBeGreaterThan(0)
    expect(declaring.filter((f) => read(f).includes('WholeHostContext'))).toEqual([])
  })

  it('reads no sessions object: a handler is given the members it names, flat (rpc/whole-host.ts `RpcMembers`)', () => {
    expect(declaring.filter((f) => /\bmgr\b/.test(read(f)))).toEqual([])
  })
})

describe('host.stop', () => {
  const handler = async (services: Parameters<typeof createRpcHandler>[2]) =>
    createRpcHandler(NO_HOST, new Map(), services)

  it('answers first, then stops the host it was given', async () => {
    let stopped = 0
    const rpc = await handler({ stopHost: () => void stopped++ })
    await expect(rpc('host.stop', {})).resolves.toEqual({ ok: true })
    expect(stopped).toBe(0)
    await eventually(() => stopped > 0)
    await quietFor(50)
    expect(stopped).toBe(1)
  })

  it('says whether a linked hub stops it for an update, so the turns it ends are listed for the next host (#1618)', async () => {
    const asked: { forUpdate: boolean }[] = []
    const rpc = await handler({ stopHost: (o) => void asked.push(o) })
    await rpc('host.stop', { forUpdate: true })
    await rpc('host.stop', {})
    await eventually(() => asked.length === 2)
    await quietFor(50)
    expect(asked).toEqual([{ forUpdate: true }, { forUpdate: false }])
  })

  it('is refused by a host with nothing to stop it through (one the app runs)', async () => {
    const rpc = await handler({})
    await expect(rpc('host.stop', {})).rejects.toThrow(/quit Centralu instead/)
  })

  const idle = { working: 0, approvals: 0, questions: 0, background: 0, terminals: 0, commandRuns: 0 }

  it('with ifIdle, a call in flight or work running makes it answer busy and stop nothing; idle, it stops and no turn can start after', async () => {
    const drain = new Drain()
    let activity = { ...idle }
    let stopped = 0
    const rpc = await handler({ stopHost: () => void stopped++, stopGate: createStopGate({ drain, activity: () => activity }) })
    const call = (method: string, params: unknown) => drain.track(`rpc ${method}`, () => rpc(method, params))

    let release = () => {}
    const send = drain.track('rpc sessions.send', () => new Promise<void>((r) => (release = r)))
    await expect(call('host.stop', { ifIdle: true })).resolves.toEqual({ ok: false, busy: idle, calls: 1 })
    release()
    await send
    activity = { ...idle, working: 1 }
    await expect(call('host.stop', { ifIdle: true })).resolves.toEqual({ ok: false, busy: { ...idle, working: 1 }, calls: 0 })
    activity = { ...idle, terminals: 1 }
    await expect(call('host.stop', { ifIdle: true })).resolves.toMatchObject({ ok: false })
    await quietFor(100)
    expect(stopped).toBe(0)

    activity = { ...idle }
    await expect(call('host.stop', { ifIdle: true })).resolves.toEqual({ ok: true })
    await expect(drain.track('rpc sessions.send', async () => 'started')).rejects.toBeInstanceOf(DrainCut)
    await eventually(() => stopped > 0)
    await quietFor(50)
    expect(stopped).toBe(1)
  })

  it('without ifIdle stops as before, whatever runs; with ifIdle and no way to tell, it refuses', async () => {
    let stopped = 0
    const rpc = await handler({ stopHost: () => void stopped++, stopGate: createStopGate({ drain: new Drain(), activity: () => ({ ...idle, working: 3 }) }) })
    await expect(rpc('host.stop', {})).resolves.toEqual({ ok: true })
    await eventually(() => stopped > 0)
    await quietFor(50)
    expect(stopped).toBe(1)
    const blind = await handler({ stopHost: () => void stopped++ })
    await expect(blind('host.stop', { ifIdle: true })).rejects.toThrow(/cannot tell whether it is idle/)
  })

  it('takes the window’s notice that the system is ending, and that it is not (host.systemEnding, #1970)', async () => {
    const said: boolean[] = []
    const rpc = await handler({ systemEnding: (cancelled) => void said.push(cancelled) })
    await expect(rpc('host.systemEnding', {})).resolves.toEqual({ ok: true })
    await expect(rpc('host.systemEnding', { cancelled: true })).resolves.toEqual({ ok: true })
    expect(said).toEqual([false, true])
  })

  it('keeps what a sign-in’s serve says about taking over (host.handover)', async () => {
    const said: unknown[] = []
    const rpc = await handler({ handover: (h) => void said.push(h) })
    await expect(rpc('host.handover', { handover: { state: 'waiting', since: 5 } })).resolves.toEqual({ ok: true })
    await expect(rpc('host.handover', { handover: null })).resolves.toEqual({ ok: true })
    expect(said).toEqual([{ state: 'waiting', since: 5 }, null])
  })
})

describe('requests.list and requests.answer', () => {
  const handler = (services: Parameters<typeof createRpcHandler>[2]) => createRpcHandler(NO_HOST, new Map(), services)
  const request = { requestId: 'r1', method: 'trash.purge', question: 'Delete "x" for good?', client: null, session: null, createdAt: 1, expiresAt: 2 }

  it('lists what waits and passes the answer on, checking its shape first', async () => {
    const answered: [string, string][] = []
    const rpc = handler({ requests: { list: () => [request], answer: (id, d) => (answered.push([id, d]), id === 'r1') } })
    await expect(rpc('requests.list', {})).resolves.toEqual([request])
    await expect(rpc('requests.answer', { requestId: 'r1', decision: 'allow' })).resolves.toEqual({ ok: true })
    await expect(rpc('requests.answer', { requestId: 'gone', decision: 'deny' })).resolves.toEqual({ ok: false })
    await expect(rpc('requests.answer', { requestId: 'r1', decision: 'always' })).rejects.toThrow()
    expect(answered).toEqual([['r1', 'allow'], ['gone', 'deny']])
  })

  it('has nothing waiting on a host without the service, and answers nothing', async () => {
    const rpc = handler({})
    await expect(rpc('requests.list', {})).resolves.toEqual([])
    await expect(rpc('requests.answer', { requestId: 'r1', decision: 'allow' })).resolves.toEqual({ ok: false })
  })
})

describe('agents.detect and the setup actions', () => {
  const adapter = (name: string, found: { installed: boolean; loggedIn: boolean }, setup?: unknown) =>
    ({
      tool: name,
      descriptor: { name, label: name.toUpperCase(), mark: name[0], install: `install ${name}`, login: `login ${name}` },
      detect: async () => ({ tool: name, ...found, detail: '' }),
      ...(setup ? { setup } : {}),
    }) as never

  it('reports installed-but-signed-out for a tool that signs in from a terminal, and ready, and not installed', async () => {
    const adapters = new Map([
      ['t1', adapter('t1', { installed: true, loggedIn: false })],
      ['t2', adapter('t2', { installed: true, loggedIn: true })],
      ['t3', adapter('t3', { installed: false, loggedIn: false })],
    ])
    const rpc = createRpcHandler(NO_HOST, adapters, {})
    const found = (await rpc('agents.detect', {})) as { name: string; setup: { state: string; signIn: string } }[]
    expect(found.map((t) => [t.name, t.setup.state, t.setup.signIn])).toEqual([
      ['t1', 'signed_out', 'terminal'],
      ['t2', 'ready', 'terminal'],
      ['t3', 'not_installed', 'terminal'],
    ])
    expect(found.every((t) => RpcMethods['agents.detect'].result.safeParse([t]).success)).toBe(true)
  })

  it('asks only the tool it is asked about, and none for one it does not have', async () => {
    const other = vi.fn()
    const rpc = createRpcHandler(NO_HOST, new Map([['t1', adapter('t1', { installed: true, loggedIn: true })], ['t2', { tool: 't2', detect: other } as never]]), {})
    expect(await rpc('agents.detect', { tool: 't1' })).toMatchObject([{ name: 't1', loggedIn: true }])
    expect(await rpc('agents.detect', { tool: 't3' })).toEqual([])
    expect(other).not.toHaveBeenCalled()
  })

  it('names the tools without asking any of them, for a window that is starting (#3188)', async () => {
    const detect = vi.fn()
    const unasked = { ...(adapter('t1', { installed: true, loggedIn: true }) as object), detect, deleteExternalConversation: async () => {} } as never
    const known = await createRpcHandler(NO_HOST, new Map([['t1', unasked], ['t2', adapter('t2', { installed: false, loggedIn: false })]]), {})('agents.known', {})
    expect(known).toEqual([
      { name: 't1', label: 'T1', mark: 't', install: 'install t1', login: 'login t1', deletesConversation: true },
      { name: 't2', label: 'T2', mark: 't', install: 'install t2', login: 'login t2', deletesConversation: false },
    ])
    expect(detect).not.toHaveBeenCalled()
  })

  it('a tool whose refused sign-in is being replaced cannot be used before it ends (#3104)', async () => {
    const setup = (state: string) => ({ state, install: 'terminal', signIn: 'terminal' })
    const inState = (state: string) => ({ ...(adapter('t1', { installed: true, loggedIn: true }) as object), detect: async () => ({ installed: true, loggedIn: true, detail: '', setup: setup(state) }) }) as never
    const usable = async (state: string) => ((await createRpcHandler(NO_HOST, new Map([['t1', inState(state)]]), {})('agents.detect', {})) as { loggedIn: boolean }[])[0]!.loggedIn
    expect([await usable('signed_out'), await usable('signing_in'), await usable('ready')]).toEqual([false, false, true])
  })

  it('tells the windows a tool a turn found signed out is signed in again, once its detect says so', async () => {
    const told: unknown[] = []
    const signIns = new ToolSignIns((e) => told.push(e), () => 't1', async () => null)
    signIns.detected('t1', { state: 'ready', install: 'terminal', signIn: 'terminal' })
    signIns.observe({ type: 'error', sessionId: 's1', error: { code: 'not_logged_in', message: '', retryable: false } })
    const rpc = createRpcHandler(NO_HOST, new Map([['t1', adapter('t1', { installed: true, loggedIn: true })]]), { signIns })
    await rpc('agents.detect', {})
    expect(told.at(-1)).toEqual({ type: 'tool_setup', tool: 't1', setup: { state: 'ready', install: 'terminal', signIn: 'terminal' } })
  })

  it("passes the install and sign-in to the tool's own setup, and refuses them for a tool that has none", async () => {
    const calls: string[] = []
    const setup = { state: 'installing', install: 'centralu', signIn: 'centralu' }
    const control = {
      current: () => setup,
      install: () => (calls.push('install'), setup),
      cancelInstall: async () => (calls.push('cancelInstall'), setup),
      signIn: () => (calls.push('signIn'), setup),
      cancelSignIn: async () => (calls.push('cancelSignIn'), setup),
      onChange: () => () => {},
    }
    const rpc = createRpcHandler(NO_HOST, new Map([['own', adapter('own', { installed: false, loggedIn: false }, control)], ['term', adapter('term', { installed: true, loggedIn: true })]]), {})
    for (const m of ['agents.installTool', 'agents.cancelInstallTool', 'agents.signIn', 'agents.cancelSignIn'] as const) await expect(rpc(m, { tool: 'own' })).resolves.toEqual(setup)
    expect(calls).toEqual(['install', 'cancelInstall', 'signIn', 'cancelSignIn'])
    await expect(rpc('agents.installTool', { tool: 'term' })).rejects.toThrow(/from a terminal/)
    await expect(rpc('agents.signIn', { tool: 'nope' })).rejects.toThrow(/Unknown tool/)
    await expect(rpc('agents.signInWithKey', { tool: 'own', key: 'sk-marker' })).rejects.toThrow(/cannot pass an API key to own/)
  })

  it('a tool with its own sign-in gets the way and the key, and answers with what the detect finds after it, but has no install here (#3104)', async () => {
    const calls: unknown[] = []
    const out = { state: 'signed_out' as const, install: 'terminal' as const, signIn: 'terminal' as const }
    const ready = { ...out, state: 'ready' as const }
    const control = {
      current: () => out,
      signIn: (way: string) => (calls.push(way), { ...out, state: 'signing_in' }),
      signInWithKey: async (key: string) => (calls.push(key), out),
      cancelSignIn: async () => (calls.push('cancel'), out),
      onChange: () => () => {},
    }
    const signIns = new ToolSignIns(() => {}, () => 't1', async () => ({ label: 'T1', setup: ready }))
    const rpc = createRpcHandler(NO_HOST, new Map([['t1', adapter('t1', { installed: true, loggedIn: false }, control)]]), { signIns })
    await expect(rpc('agents.signIn', { tool: 't1', way: 'web' })).resolves.toMatchObject({ state: 'signing_in' })
    await expect(rpc('agents.signInWithKey', { tool: 't1', key: 'sk-marker' })).resolves.toEqual(ready)
    await expect(rpc('agents.cancelSignIn', { tool: 't1' })).resolves.toEqual(ready)
    expect(calls).toEqual(['web', 'sk-marker', 'cancel'])
    for (const m of ['agents.installTool', 'agents.cancelInstallTool'] as const) await expect(rpc(m, { tool: 't1' })).rejects.toThrow(/cannot install t1/)
    await expect(rpc('agents.signInWithKey', { tool: 't1', key: '' })).rejects.toThrow()
  })
})

describe('parameters at the boundary', () => {
  const calls: string[] = []
  const mgr = { inputs: { interrupt: () => void calls.push('interrupt') }, projects: { registry: { listProjects: () => [] } }, preferences: {} } as unknown as TestHost
  const rpc = createRpcHandler(mgr, new Map())
  const messageOf = (schemaName: 'agents.interrupt', params: unknown) => {
    const r = RpcMethods[schemaName].params.safeParse(params)
    return r.success ? '' : r.error.message
  }

  it('a parsed method with bad parameters answers the schema error and runs nothing', async () => {
    await expect(rpc('agents.interrupt', {})).rejects.toThrow(messageOf('agents.interrupt', {}))
    expect(calls).toEqual([])
    await rpc('agents.interrupt', { sessionId: 's1' })
    expect(calls).toEqual(['interrupt'])
  })

  it('a method that takes no parameters never looks at them', async () => {
    await expect(rpc('projects.list', 'anything')).resolves.toEqual([])
  })

  it('host.stop still checks it can stop before it reads its parameters', async () => {
    await expect(rpc('host.stop', { ifIdle: 'yes' })).rejects.toThrow(/quit Centralu instead/)
  })
})

describe('a slow call (#2786)', () => {
  const slowDetect = (ms: number) =>
    new Map([['t', { tool: 't', descriptor: { name: 't', label: 'T', mark: 't', install: '', login: '' }, detect: () => new Promise((r) => setTimeout(() => r({ tool: 't', installed: true, loggedIn: true, detail: '' }), ms)) }]]) as never

  it("is written to the host's log with its method and time; a quick one is not", async () => {
    vi.useFakeTimers()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (const ms of [300, 301]) {
        const call = createRpcHandler(NO_HOST, slowDetect(ms), {})('agents.detect', {})
        await vi.advanceTimersByTimeAsync(ms)
        await call
      }
      expect(log.mock.calls).toEqual([['[rpc] slow: agents.detect took 301 ms']])
    } finally {
      log.mockRestore()
      vi.useRealTimers()
    }
  })
})

describe("a window's memory report through the RPC door (#2792, memory-probe.ts)", () => {
  const rpcOf = (memoryProbe?: { report: (p: { counts?: Record<string, number> }) => { on: boolean } }) => createRpcHandler(NO_HOST, new Map(), memoryProbe ? { memoryProbe } : {})

  it('answers off on a host without the probe', async () => {
    expect(await rpcOf()('ui.reportMemory', { counts: { domElements: 3 } })).toEqual({ on: false })
  })

  it('hands the counts on, and refuses a count that is text, a fraction, or under a key that is not a name', async () => {
    const reports: unknown[] = []
    const rpc = rpcOf({ report: (p) => (reports.push(p), { on: true }) })
    expect(await rpc('ui.reportMemory', { counts: { domElements: 3, 'store.chatItems': 10 } })).toEqual({ on: true })
    expect(reports).toEqual([{ counts: { domElements: 3, 'store.chatItems': 10 } }])
    await expect(rpc('ui.reportMemory', { counts: { domElements: 'secret text' } })).rejects.toThrow()
    await expect(rpc('ui.reportMemory', { counts: { domElements: 1.5 } })).rejects.toThrow()
    await expect(rpc('ui.reportMemory', { counts: { '/Users/me/project': 1 } })).rejects.toThrow()
    expect(reports).toHaveLength(1)
  })
})

describe('secrets.save (#3014)', () => {
  const files = realOs().files.promises
  const MARKER = 'marker-value-3014'
  const SESSION = '00000000-0000-4000-8000-000000000001'

  let root = ''
  let logged: string[]
  let rpc: ReturnType<typeof createRpcHandler>

  beforeEach(() => {
    root = tempRoot('cc-secret-rpc-')
    vi.stubEnv('CC_DATA_DIR', root)
    logged = []
    for (const to of ['log', 'warn', 'error'] as const) vi.spyOn(console, to).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(' ')))
    const store = new Store()
    store.projects.addProject({ id: 'p1', path: join(root, 'p1'), name: 'p1', trusted: true })
    seedSession(store, 'p1', SESSION, 'worker', 'ext-1', { name: 'worker' })
    rpc = createRpcHandler(testHost(store, new Map(), () => {}), new Map())
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await removeTree(root)
  })

  const save = (value: string, sessionId = SESSION, file = 'ab'.repeat(16)) => rpc('secrets.save', { sessionId, file, value })
  const written = () => files.readdir(join(root, 'secrets')).catch(() => [])

  it('writes the value for a session here and answers with the path alone', async () => {
    const answer = await save(`${MARKER}\r\n`)
    expect(answer).toEqual({ path: join(root, 'secrets', (await written())[0]!) })
    expect(await files.readFile((answer as { path: string }).path, 'utf8')).toBe(`${MARKER}\r\n`)
    expect(logged.join('\n')).not.toContain(MARKER)
  })

  it('is the window’s alone: no agent and no script saves one', () => {
    expect(limitedRefusal(METHOD_RIGHTS, 'secrets.save', { sessionId: SESSION, file: 'ab'.repeat(16), value: MARKER }, null, SESSION)).toMatchObject({ rights: 'window', message: expect.not.stringContaining(MARKER) })
  })

  it.each([
    ['one that is too long', () => save(MARKER + 'x'.repeat(MAIL_SECRET_MAX_CHARS)), /too long/],
    ['an empty one', () => save(''), /too_small/],
    ['one for a session that is not here', () => save(MARKER, '00000000-0000-4000-8000-00000000000f'), /Session not found/],
    ['one for an id that is a path', () => save(MARKER, '../../elsewhere'), /invalid_format/],
    ['one for a file elsewhere', () => save(MARKER, SESSION, '../elsewhere'), /invalid_format/],
    [
      'one the disk does not take, slowly',
      () => {
        const now = Date.now()
        vi.spyOn(files, 'writeFile').mockImplementationOnce(async (path) => {
          vi.spyOn(Date, 'now').mockReturnValue(now + 60_000)
          throw Object.assign(new Error(`EACCES: permission denied, open '${String(path)}'`), { code: 'EACCES' })
        })
        return save(MARKER)
      },
      /The secret could not be written to its file \(EACCES\)\. Nothing was sent\.$/,
    ],
  ])('refuses %s, writes nothing, and says the value neither in the refusal nor in the log', async (_, call, says) => {
    const refusal = await call().then(() => null, (e: unknown) => e)
    expect(String(refusal)).toMatch(says)
    expect(`${String(refusal)} ${JSON.stringify(refusal)} ${logged.join('\n')}`).not.toMatch(new RegExp(`${MARKER}|[0-9a-f]{32}`))
    expect(await written()).toEqual([])
  })

  it('names a slow write in the log without its value', async () => {
    const now = Date.now()
    const { writeFile } = files
    vi.spyOn(files, 'writeFile').mockImplementationOnce(async (...a: Parameters<typeof writeFile>) => {
      vi.spyOn(Date, 'now').mockReturnValue(now + 60_000)
      return writeFile.apply(files, a)
    })
    await save(MARKER)
    expect(logged.join('\n')).toMatch(/slow: secrets\.save/)
    expect(logged.join('\n')).not.toContain(MARKER)
  })

  it('takes one as long as the limit', async () => {
    const value = 'é'.repeat(MAIL_SECRET_MAX_CHARS)
    const { path } = (await save(value)) as { path: string }
    expect(await files.readFile(path, 'utf8')).toBe(value)
  })
})
