import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { RpcMethods } from '@cc/protocol'
import { ROUTES, createRpcHandler } from './rpc.js'
import { renderRoutesDoc } from './rpc/routes-doc.js'
import { HUB, app, project, view } from './links/routes.js'
import { ToolSignIns } from './tool-sign-ins.js'
import { Drain, DrainCut } from './drain.js'
import { createStopGate } from './lifecycle/stop-gate.js'
import type { TestHost } from './test-host.js'
import { DevTabs } from './transport/dev-tabs.js'

/** A host with no sessions, for the handlers that read none: the preferences' store is taken from it when the handler is made */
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

describe('how each method reaches a linked machine, written down', () => {
  it('docs/generated/routes.md is what the declarations say (run `pnpm docs:routes` after changing a route)', () => {
    expect(readFileSync(fileURLToPath(new URL('../../../docs/generated/routes.md', import.meta.url)), 'utf8')).toBe(renderRoutesDoc(ROUTES))
  })

  it('names what a route adds to its kind, and only that', () => {
    const doc = renderRoutesDoc(
      new Map([
        ['a.hub', HUB],
        ['a.app', app((r) => r)],
        ['a.view', view(['projectId', 'instanceId'])],
        ['a.plain', project()],
        ['a.fixed', project(undefined, (p) => p)],
        ['a.away', { kind: 'noRemote', key: 'sessionId', refuse: () => null }],
        ['a.usage', { kind: 'machine', sharesAccount: true }],
      ]),
    )
    const line = (m: string) => doc.split('\n').find((l) => l.startsWith(`- \`${m}\``))
    expect(line('a.hub')).toBe('- `a.hub`')
    expect(line('a.plain')).toBe('- `a.plain`')
    expect(line('a.app')).toBe('- `a.app`: by `machine` when there is no project; answer rewritten')
    expect(line('a.fixed')).toBe('- `a.fixed`: parameters rewritten')
    expect(line('a.view')).toBe('- `a.view`: by `projectId`, `instanceId`')
    expect(line('a.away')).toBe('- `a.away`: by `sessionId`; answered here for a remote one')
    expect(line('a.usage')).toBe("- `a.usage`: a tool on the hub's account reads its limits on the hub")
    // A kind no method has gets no heading
    expect(doc).not.toContain('## chain')
    expect(doc).toContain('## hub')
  })
})

/**
 * `host.stop` (`centralu serve --stop`, docs/agent-host/remote/serve.md): a serve-started host ends itself in
 * order once the answer is out; a host under the app's keeper refuses, since the app stops it and the
 * keeper would only start it again.
 */
describe('host.stop', () => {
  const handler = async (services: Parameters<typeof createRpcHandler>[2]) =>
    createRpcHandler(NO_HOST, new Map(), services)

  it('answers first, then stops the host it was given', async () => {
    let stopped = 0
    const rpc = await handler({ stopHost: () => void stopped++ })
    await expect(rpc('host.stop', {})).resolves.toEqual({ ok: true })
    expect(stopped).toBe(0)
    await new Promise((r) => setTimeout(r, 100))
    expect(stopped).toBe(1)
  })

  it('says whether a linked hub stops it for an update, so the turns it ends are listed for the next host (#1618)', async () => {
    const asked: { forUpdate: boolean }[] = []
    const rpc = await handler({ stopHost: (o) => void asked.push(o) })
    await rpc('host.stop', { forUpdate: true })
    await rpc('host.stop', {})
    await new Promise((r) => setTimeout(r, 100))
    expect(asked).toEqual([{ forUpdate: true }, { forUpdate: false }])
  })

  it('is refused by a host with nothing to stop it through (one the app runs)', async () => {
    const rpc = await handler({})
    await expect(rpc('host.stop', {})).rejects.toThrow(/quit the app instead/)
  })

  /*
   * #1224: the hand-over into the Windows sign-in asked the activity, then stopped, over two calls; a turn the
   * hub started in between was ended with the host. `ifIdle` checks and acts in one step on the host, counting calls in
   * flight (one may be about to start a turn), and from its yes on refuses every new call
   */
  const idle = { working: 0, approvals: 0, questions: 0, background: 0, terminals: 0, commandRuns: 0 }

  it('with ifIdle, a call in flight or work running makes it answer busy and stop nothing; idle, it stops and no turn can start after', async () => {
    const drain = new Drain()
    let activity = { ...idle }
    let stopped = 0
    const rpc = await handler({ stopHost: () => void stopped++, stopGate: createStopGate({ drain, activity: () => activity }) })
    // As the transport runs every call: tracked by the drain
    const call = (method: string, params: unknown) => drain.track(`rpc ${method}`, () => rpc(method, params))

    // A send arrived first and has not started its turn yet
    let release = () => {}
    const send = drain.track('rpc sessions.send', () => new Promise<void>((r) => (release = r)))
    await expect(call('host.stop', { ifIdle: true })).resolves.toEqual({ ok: false, busy: idle, calls: 1 })
    release()
    await send
    // Its turn runs now
    activity = { ...idle, working: 1 }
    await expect(call('host.stop', { ifIdle: true })).resolves.toEqual({ ok: false, busy: { ...idle, working: 1 }, calls: 0 })
    // An open terminal counts as much as a turn
    activity = { ...idle, terminals: 1 }
    await expect(call('host.stop', { ifIdle: true })).resolves.toMatchObject({ ok: false })
    await new Promise((r) => setTimeout(r, 100))
    expect(stopped).toBe(0)

    activity = { ...idle }
    await expect(call('host.stop', { ifIdle: true })).resolves.toEqual({ ok: true })
    // The turn the hub starts now is refused, as retryable, instead of being cut by the stop
    await expect(drain.track('rpc sessions.send', async () => 'started')).rejects.toBeInstanceOf(DrainCut)
    await new Promise((r) => setTimeout(r, 100))
    expect(stopped).toBe(1)
  })

  it('without ifIdle stops as before, whatever runs; with ifIdle and no way to tell, it refuses', async () => {
    let stopped = 0
    const rpc = await handler({ stopHost: () => void stopped++, stopGate: createStopGate({ drain: new Drain(), activity: () => ({ ...idle, working: 3 }) }) })
    await expect(rpc('host.stop', {})).resolves.toEqual({ ok: true })
    await new Promise((r) => setTimeout(r, 100))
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

/** The person's answers to the limited credential's calls (#1405, host-requests.ts), as the window reaches them */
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

/** Every tool's setup in one shape (#59, owner 2026-10-27: the header's donut for each tool installed but signed out) */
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
  })
})

/** Parameters are parsed once, in the dispatcher: a call that fails validation answers the schema's own error and runs nothing */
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
    await expect(rpc('host.stop', { ifIdle: 'yes' })).rejects.toThrow(/quit the app instead/)
  })
})

/** Who may ask to be a trusted dev browser tab (docs/security-boundaries/dev-browser-tabs.md): a limited socket without a session only */
describe('host.devTabCode and host.trustDevTab', () => {
  it('give a code only to a limited caller without a session, and refuse a full caller’s trust call', async () => {
    const rpc = createRpcHandler(NO_HOST, new Map(), { devTabs: new DevTabs() })
    await expect(rpc('host.devTabCode', {}, { client: 1, rights: 'limited' })).resolves.toEqual({ code: expect.stringMatching(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/) })
    for (const ctx of [{ client: 1, rights: 'full' as const }, { client: 1, rights: 'limited' as const, session: 's1' }, { client: 1 }]) {
      await expect(rpc('host.devTabCode', {}, ctx)).rejects.toThrow('Only a dev browser tab holding the limited credential asks to be trusted')
    }
    await expect(rpc('host.trustDevTab', { code: 'K7M-4P2' }, { client: 1, rights: 'full' })).rejects.toThrow('Only a dev browser tab holding the limited credential')
    const serve = createRpcHandler(NO_HOST, new Map(), {})
    await expect(serve('host.devTabCode', {}, { client: 1, rights: 'limited' })).rejects.toThrow('Only a desktop host trusts a dev browser tab')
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
