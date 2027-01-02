import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RpcMethods, SHOWS_HOST_REQUESTS, setupOfDetection, type NormalizedEvent } from '@cc/protocol'
import { ToolSignIn } from './adapters/core/sign-in.js'
import { modelsFile } from './adapters/acp/models.js'
import { gatedAgent, guideExample } from './adapters/own/guide-example.test-helpers.js'
import { assemble, link } from './assembly.js'
import { hostDeps, linkedAs } from './assembly.test-helpers.js'
import { acquireInstanceLock } from './dev-services/instance-lock.js'
import { cuttableWay, programsDoc, enterHost, startDocumentedProgram } from './lifecycle/host-process.test-helpers.js'
import { takeLaunchEnv } from './lifecycle/launch-env.js'
import { Store } from './dev-services/store.js'
import type { HostToken } from './elevation.js'
import { withMachine } from './links/linked-pair.test-helpers.js'
import { RemoteClient } from './links/remote-client.js'
import { authTo, seedSession, takesHubKey } from './links/links-world.test-helpers.js'
import { storeMirror } from './links/stored.js'
import { realOs } from './os/real.js'
import { limitedToken } from './transport/limited-token.js'
import { sessionToken } from './transport/session-token.js'
import { FakeAdapter } from './sessions/manager.test-helpers.js'
import { removeTree, tempRoot } from './temp-dir.test-helpers.js'
import { eventually, quietFor, SLOW } from '../../../tooling/test-timing.js'

const started = vi.hoisted(() => [] as string[])
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  const { promisify } = await import('node:util')
  const noted = (run: object): object => {
    const call = (...args: unknown[]): unknown => {
      started.push(String(args[0]))
      return Reflect.apply(run as () => unknown, undefined, args)
    }
    const promised: unknown = Reflect.get(run, promisify.custom)
    return typeof promised === 'function' ? Object.assign(call, { [promisify.custom]: noted(promised) }) : call
  }
  const starters = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const
  return { ...real, ...Object.fromEntries(starters.map((name) => [name, noted(real[name])])) }
})

let dir = ''
let store: Store
const endings: (() => unknown)[] = []
beforeEach(() => {
  dir = tempRoot('cc-assembly-')
  store = new Store(':memory:')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  for (const end of endings.splice(0).reverse()) await end()
  vi.useRealTimers()
  vi.restoreAllMocks()
  store.close()
  await removeTree(dir)
})

const hostOn = (adapter: FakeAdapter) => hostDeps(store, dir, adapter)

class SignsIn extends FakeAdapter {
  detects = 0
  readonly setup = new ToolSignIn({
    label: 'Tool',
    ways: [{ id: 'web', label: 'Account', needs: 'browser' }],
    run: (_way, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')))),
  })

  override async detect() {
    this.detects++
    return { ...(await super.detect()), loggedIn: false, setup: this.setup.detected(setupOfDetection(true, false)) }
  }
}

it('one door serves the pages of mini app views and of reports', async () => {
  const deps = hostOn(new FakeAdapter())
  const host = assemble(deps)
  const { server } = link(host, deps, linkedAs())
  const only = (wanted: string) => async (key: string) => (key === wanted ? { status: 200, headers: {}, body: `the ${wanted}` } : null)
  vi.spyOn(host.apps.views, 'page').mockImplementation(only('view'))
  vi.spyOn(host.reports, 'page').mockImplementation(only('report'))
  const port = await server.listen()
  try {
    const at = async (key: string) => {
      const answer = await fetch(`http://127.0.0.1:${port}/${key}/`)
      return answer.ok ? answer.text() : answer.status
    }
    expect([await at('view'), await at('report'), await at('neither')]).toEqual(['the view', 'the report', 404])
  } finally {
    await server.close()
  }
})

it('a report in a reply is found by the rule of the window, not by the one of pictures', async () => {
  seedSession(store, null, 's')
  store.messages.appendMessages([{ sessionId: 's', seq: 1, role: 'assistant', kind: 'text', payload: { text: '**/w/reports/2026-12-15-plan/index.html**' }, ts: 1 }])
  const host = assemble(hostOn(new FakeAdapter()))
  const asked = vi.spyOn(host.mgr.record, 'repliesName')
  await host.reports.resolve('s', '/w/reports/2026-12-15-plan/index.html')
  expect(asked.mock.results.map((r) => r.value)).toEqual([true])
})

it('the host holds back an update while a sign-in runs, and its stop ends the sign-in without starting the tool again (#3104)', async () => {
  const adapter = new SignsIn()
  const host = assemble(hostOn(adapter))
  host.hostUpdates.updates.setAutoApply(true)
  expect(host.hostUpdates.updateAtRest()).toBe(true)
  adapter.setup.signIn('web')
  expect(host.hostUpdates.updateAtRest()).toBe(false)
  const detects = adapter.detects
  await host.signIns.stop()
  expect(adapter.setup.current().failure?.reason).toBe('cancelled')
  await new Promise((r) => setImmediate(r))
  expect(adapter.detects).toBe(detects)
  expect(host.hostUpdates.updateAtRest()).toBe(true)
})

it('notes a program the host starts', async () => {
  const os = realOs()
  started.length = 0
  await os.processes.run(os.env.execPath, ['--version'], { cwd: dir, timeoutMs: 30_000 * SLOW })
  expect(started).toContain(os.env.execPath)
})

async function hostWhosePathIsUnknown() {
  store.projects.addProject({ id: 'p1', path: dir, name: 'p1' })
  seedSession(store, 'p1', 's1')
  storeMirror(withMachine(store)).replace('m1', 'projects', [{ id: 'far', path: '/far', name: 'far' }])
  const adapter = new FakeAdapter()
  const detect = vi.spyOn(adapter, 'detect')
  const deps = hostOn(adapter)
  let known = () => {}
  const pathKnown = new Promise<void>((r) => (known = r))
  const { router } = link(assemble(deps), deps, linkedAs({ pathKnown }))
  started.length = 0
  return { call: (method: string, params: unknown = {}) => router.handle(method, params), known: () => known(), detect }
}

const FIRST_SCREEN: [string, unknown?][] = [
  ['projects.list', { withoutGit: true }],
  ['sessions.list'],
  ['grid.get'],
  ['agents.known'],
  ['prefs.get'],
  ['miniapps.list'],
  ['themes.list'],
  ['machines.list'],
  ['workspace.load'],
]

it('answers what the first screen asks while the login shell has not answered, and starts no program for it (#3188)', async () => {
  const host = await hostWhosePathIsUnknown()
  const answers = Object.fromEntries(await Promise.all(FIRST_SCREEN.map(async ([method, params]) => [method, await host.call(method, params)])))
  expect(answers).toMatchObject({ 'projects.list': [{ id: 'p1' }, { id: 'm1.far', unreachable: true }], 'sessions.list': [{ id: 's1' }], 'agents.known': [{ name: 'claude' }], 'machines.list': [{ id: 'm1', status: 'connecting' }] })
  expect(started).toEqual([])
  expect(host.detect).not.toHaveBeenCalled()
})

it.each(['app', 'keeper'])('started by the %s, it holds every other call until the first screen has its lists, or 3 seconds after it can listen without a window (#3188)', async (by) => {
  const env: Record<string, string> = by === 'app' ? { CC_STARTED_BY: 'app' } : { CC_KEEPER: '1' }
  const rig = (hostToken: Promise<HostToken>) => {
    const deps = { ...hostOn(new FakeAdapter()), launch: takeLaunchEnv({ ...env }) }
    const { router, programsMayStart } = link(assemble(deps), deps, { selfName: () => 'here', stopHost: undefined, systemEnding: () => {}, pathKnown: Promise.resolve(), hostToken })
    const seen = { start: false, detected: false }
    void programsMayStart.then(() => (seen.start = true))
    void router.handle('agents.detect', {}).then(() => (seen.detected = true))
    return { router, seen }
  }
  const said = () => vi.mocked(console.error).mock.calls.filter(([line]) => String(line).includes("the first screen's lists: asked "))
  const { router, seen } = rig(Promise.resolve({ elevated: null, logon: null }))
  const [last, ...others] = FIRST_SCREEN
  for (const [method, params] of others) await router.handle(method, params ?? {})
  await new Promise((r) => setImmediate(r))
  expect([seen, said().length]).toEqual([{ start: false, detected: false }, 0])
  await router.handle(last![0], last![1])
  for (let sending = 0; sending < 50; sending++) await Promise.resolve()
  expect(seen.start).toBe(false)
  await vi.waitFor(() => expect([seen, said().length]).toEqual([{ start: true, detected: true }, 1]))

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const alone = rig(new Promise(() => {}))
  await vi.advanceTimersByTimeAsync(5_999)
  expect(alone.seen).toEqual({ start: false, detected: false })
  await vi.advanceTimersByTimeAsync(1)
  expect(alone.seen.start).toBe(true)
  expect(said()).toHaveLength(1)
})

it('listens after 3 seconds without the rights it runs with, when Windows never says them (#3188)', async () => {
  const deps = hostOn(new FakeAdapter())
  const host = assemble(deps)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { elevation } = link(host, deps, { selfName: () => 'here', stopHost: undefined, systemEnding: () => {}, pathKnown: Promise.resolve(), hostToken: new Promise(() => {}) })
  let listens = false
  void elevation.then(() => (listens = true))
  await vi.advanceTimersByTimeAsync(2_999)
  expect(listens).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(listens).toBe(true)
})

it.each([
  ['projects.list', {}],
  ['projects.list', undefined],
  ['agents.detect', {}],
])('holds %s %j, which starts programs, until the PATH is known (#3188)', async (method, params) => {
  const host = await hostWhosePathIsUnknown()
  let answered = false
  const answer = host.call(method, params).then(() => (answered = true))
  await quietFor(100)
  expect(answered).toBe(false)
  expect(started).toEqual([])
  expect(host.detect).not.toHaveBeenCalled()
  host.known()
  await answer
  expect(answered).toBe(true)
})

async function hostForPrograms(more: Partial<ReturnType<typeof hostDeps>> = {}) {
  const adapter = new FakeAdapter()
  const events: NormalizedEvent[] = []
  let send = (e: NormalizedEvent) => void events.push(e)
  const deps = { ...hostOn(adapter), ...more, events: (e: NormalizedEvent) => send(e) }
  const { hostUpdates, ...rest } = assemble(deps)
  const linked = link({ hostUpdates, ...rest }, deps, linkedAs())
  send = (e) => {
    events.push(e)
    linked.server.broadcast(e)
  }
  const lock = acquireInstanceLock(`${dir}/store.db`)
  if (!lock.ok) throw new Error('the lock is held')
  const port = await linked.server.listen()
  lock.sayPort(port)
  endings.push(async () => {
    await linked.server.close()
    lock.release()
  })
  return {
    ...linked,
    mgr: rest.mgr,
    hostUpdates,
    adapter,
    events,
    port,
    sayPort: lock.sayPort,
    enter: (token: string, more: object = {}) => enterHost(port, token, more),
    window: () => enterHost(port, 'token', { shows: [SHOWS_HOST_REQUESTS] }),
  }
}
const heard = ({ frames }: Awaited<ReturnType<typeof enterHost>>) => frames.filter((f) => f.event?.type === 'programs_changed').length
type Allowed = { program: { id: string; name: string; connected: boolean }; key: string }

it("the document's program finds the host, proves it, sends and hears under the name the person gave, and leaves when it is revoked (#3385)", async () => {
  store.projects.addProject({ id: 'p1', path: dir, name: 'p1', trusted: true })
  const host = await hostForPrograms()
  const window = await host.window()
  const { program, key } = await window.call<Allowed>('programs.allow', { name: 'Chat bot' })
  const session = await window.call<{ id: string }>('agents.createSession', { projectId: 'p1', cwd: dir, tool: 'claude' })
  await window.call('sessions.rename', { sessionId: session.id, name: 'shop' })
  const agent = async (sent: number) => {
    await eventually(() => host.adapter.last?.sent.length === sent)
    return host.adapter.last!
  }
  await window.call('agents.send', { sessionId: session.id, text: 'before the program' })
  ;(await agent(1)).finishTurn()
  const way = await cuttableWay(host.port)
  endings.push(async () => void way.close())
  host.sayPort(way.port)
  const bot = startDocumentedProgram(dir, key, 'shop')
  endings.push(bot.end)
  await eventually(() => bot.said.includes('Connected'))
  expect(await window.call('programs.list')).toEqual([{ ...program, connected: true }])
  bot.type('hello there')
  ;(await agent(2)).finishTurn()
  await eventually(() => bot.said.some((line) => line.includes('hello there')))
  way.cut()
  await eventually(() => bot.said.filter((line) => line === 'Connected').length === 2)
  await window.call('agents.send', { sessionId: session.id, text: 'stop here' })
  ;(await agent(3)).emitEvent({ type: 'state_change', sessionId: session.id, state: 'waiting_input', reason: 'interrupted' })
  await window.call('agents.send', { sessionId: session.id, text: 'and fail' })
  ;(await agent(4)).emitError('it failed')
  await eventually(() => bot.said.includes('it failed') && bot.said.some((line) => line.includes('and fail')))
  expect(bot.said.filter((line) => line.startsWith('echo:'))).toEqual([expect.stringContaining('Chat bot'), 'echo:stop here', 'echo:and fail'])
  expect(host.adapter.last!.sent[1]).toContain('The script "Chat bot"')
  expect(host.events.find((e) => e.type === 'user_message' && e.fromScript)).toMatchObject({ text: 'hello there', fromScript: { credential: 'Chat bot' } })

  await window.call('programs.revoke', { programId: program.id })
  expect(await bot.ended).toBe(1)
  expect(await window.call('programs.list')).toEqual([])
  const again = startDocumentedProgram(dir, key, 'shop')
  endings.push(again.end)
  await eventually(() => again.said.includes('Not connected, trying again'))
  expect(again.said).toContain('Another program has the port, or the key was revoked')
  expect(await (await host.enter(key)).closed).toBe('4001 bad token')

  const secret = key.split(':')[2]!
  const said = [vi.mocked(console.error).mock.calls, host.events, window.frames.filter((f) => f.id !== 'c1'), store.settings.appSetting('allowed_programs')]
  expect(JSON.stringify(said)).not.toContain(secret)
  expect(JSON.stringify(window.frames)).toContain(secret)
}, 60_000 * SLOW)

it('only a window of this computer allows, lists and revokes programs, and adds, checks, changes and removes agents of your own: no program, session, linked computer or mini app does', async () => {
  store.projects.addProject({ id: 'p1', path: dir, name: 'p1' })
  seedSession(store, 'p1', 's1')
  const serveState = `${dir}/serve.json`
  const { full, keys } = takesHubKey('token')
  realOs().files.writeFileSync(serveState, JSON.stringify({ v: 2, key: 'token', full, keys }))
  const host = await hostForPrograms({ launch: takeLaunchEnv({ CC_SERVE: '1', CC_SERVE_STATE: serveState }) })
  const window = await host.window()
  const { program, key } = await window.call<Allowed>('programs.allow', { name: 'Chat bot' })
  const hub = await new Promise<RemoteClient>((resolve) => {
    const client: RemoteClient = new RemoteClient({ url: `ws://127.0.0.1:${host.port}`, auth: authTo(host.port, 'token') }, { hello: () => resolve(client) })
    client.connect()
  })
  endings.push(() => hub.close())
  const callers = {
    program: (await host.enter(key, { shows: [SHOWS_HOST_REQUESTS] })).call,
    script: (await host.enter(limitedToken('token'), { shows: [SHOWS_HOST_REQUESTS] })).call,
    session: (await host.enter(sessionToken('token', 's1'), { shows: [SHOWS_HOST_REQUESTS] })).call,
    'linked computer': (method: string, params: unknown) => hub.call(method, params),
    'mini app': (method: string, params: unknown) => host.router.handle(method, params),
  }
  for (const [who, call] of Object.entries(callers))
    for (const [method, params] of Object.entries({ 'programs.list': {}, 'programs.allow': { name: 'Mine' }, 'programs.revoke': { programId: program.id }, 'ownAgents.list': {}, 'ownAgents.add': { name: 'Mine', command: 'mine' }, 'ownAgents.change': { id: 'mine-00000000', name: 'Mine', command: 'mine' }, 'ownAgents.remove': { agentId: 'mine-00000000' }, 'ownAgents.check': { agentId: 'mine-00000000' } }))
      await expect(call(method, params), `${who} ${method}`).rejects.toThrow(/only (?:the|in a) Centralu window/i)
  expect(await window.call('programs.list')).toEqual([{ ...program, connected: true }])
})

const ownAgents = async () => {
  vi.stubEnv('CC_DATA_DIR', dir)
  for (const home of ['HOME', 'USERPROFILE']) vi.stubEnv(home, dir)
  endings.push(() => vi.unstubAllEnvs())
  store.projects.addProject({ id: 'p1', path: dir, name: 'p1', trusted: true })
  const host = await hostForPrograms()
  const window = await host.window()
  const listed = async () => (await window.call<{ agents: { id: string; name: string; command: string; missing: string | null }[] }>('ownAgents.list')).agents
  return { ...host, window, listed, add: async (name: string, command: string) => (await window.call('ownAgents.add', { name, command }), (await listed()).at(-1)!) }
}
type Row = { id: string; state: string; live?: boolean }

it('an agent of your own works without a restart, and removing it while it works ends its program and leaves its session readable (#3643)', async () => {
  const command = guideExample(dir)
  const { window, listed, add, mgr, events } = await ownAgents()
  const agent = await add('My Agent', command)
  expect(agent).toEqual({ id: expect.stringMatching(/^my-agent-[0-9a-f]{8}$/), name: 'My Agent', command, missing: null })
  expect(await window.call('agents.known')).toContainEqual(expect.objectContaining({ name: agent.id, label: 'My Agent', own: true }))
  const { id: sessionId } = await window.call<Row>('agents.createSession', { projectId: 'p1', cwd: dir, tool: agent.id })
  const text = () => events.map((e) => (e.type === 'message_delta' ? e.text : '')).join('')
  await window.call('agents.send', { sessionId, text: 'Say word-one' })
  await eventually(() => events.some((e) => e.type === 'turn_complete'))
  expect(text()).toContain('word-one')

  await window.call('ownAgents.change', { id: agent.id, name: 'Renamed', command })
  expect(await listed()).toEqual([{ ...agent, name: 'Renamed' }])
  await window.call('agents.send', { sessionId, text: 'Keep working' })
  await eventually(() => /pid \d+/.test(text()))
  const pid = Number(/pid (\d+)/.exec(text())![1])
  realOs().files.mkdirSync(modelsFile(agent.id), { recursive: true })
  await window.call('ownAgents.remove', { agentId: agent.id })
  await eventually(() => !realOs().processes.alive(pid))
  expect(await listed()).toEqual([])
  expect(mgr.table.listSessions().find((r) => r.id === sessionId)).toMatchObject({ tool: agent.id, live: false })
  expect(JSON.stringify(await window.call('messages.load', { sessionId }))).toContain('word-one')
  await expect(window.call('agents.send', { sessionId, text: 'Say word-two' })).rejects.toThrow(`${agent.id} is not on this computer`)

  const again = await add('My Agent', command)
  expect(again.id).not.toBe(agent.id)
  await expect(window.call('agents.send', { sessionId, text: 'Say word-two' })).rejects.toThrow(`${agent.id} is not on this computer`)
}, 120_000 * SLOW)

it('agents of your own are kept for the next start; a program that is not found is said in the list and at the start of a session (#3643)', async () => {
  const { window, listed, add } = await ownAgents()
  const agent = await add('\u{1F9EA}', 'no-such-program-here acp')
  const missing = 'no-such-program-here was not found on this computer. Check the command in Settings \u2192 Agents.'
  expect(agent).toMatchObject({ id: expect.stringMatching(/^agent-[0-9a-f]{8}$/), missing })
  await expect(window.call('agents.createSession', { projectId: 'p1', cwd: dir, tool: agent.id })).rejects.toThrow(missing)
  const next = hostOn(new FakeAdapter())
  expect(assemble(next).ownAgents.list()).toEqual(await listed())
  expect(next.adapters.get(agent.id)?.own).toBe(true)
})

it('an agent of your own removed while a session starts leaves no program and no session (#3643)', async () => {
  const gate = `${dir}/gate`
  const { window, add, mgr } = await ownAgents()
  const agent = await add('Slow', gatedAgent(dir)('m', gate))
  const starting = window.call('agents.createSession', { projectId: 'p1', cwd: dir, tool: agent.id }).catch((e: unknown) => String(e))
  const { files, processes } = realOs()
  await eventually(() => files.existsSync(gate) && files.readFileSync(gate, 'utf8') !== '')
  await window.call('ownAgents.remove', { agentId: agent.id })
  files.writeFileSync(`${gate}.open`, '')
  expect(await starting).toContain('Slow was removed')
  await eventually(() => !processes.alive(Number(files.readFileSync(gate, 'utf8'))))
  expect(mgr.table.listSessions()).toEqual([])
}, 60_000 * SLOW)

it('an agent of your own whose command changed lists the models of the new command, and its command is told to nobody but a window (#3643)', async () => {
  const offers = gatedAgent(dir)
  const { window, add, enter } = await ownAgents()
  const agent = await add('Models', offers('old'))
  endings.push(() => window.call('ownAgents.remove', { agentId: agent.id }))
  const models = async () => (await window.call<{ models: { id: string }[] }>('agents.models', { tool: agent.id })).models.map((m) => m.id).join()
  const start = () => window.call('agents.createSession', { projectId: 'p1', cwd: dir, tool: agent.id })
  await start()
  await eventually(async () => (await models()) === 'old')
  await window.call('ownAgents.change', { id: agent.id, name: 'Models', command: offers('new') })
  expect(await models()).toBe('')
  await start()
  await eventually(async () => (await models()) === 'new')
  const script = await enter(limitedToken('token'))
  for (const method of ['agents.detect', 'agents.known']) expect(JSON.stringify(await script.call(method)), method).not.toContain('gated.mjs')
}, 60_000 * SLOW)

it('a stored agent of your own cannot stand in for one that ships (#3643)', () => {
  const shipped = new FakeAdapter()
  store.settings.setAppSetting('own_agents', JSON.stringify([{ id: shipped.tool, name: 'Other', command: 'other' }]))
  const deps = hostOn(shipped)
  expect(assemble(deps).ownAgents.list()).toEqual([])
  expect(deps.adapters.get(shipped.tool)).toBe(shipped)
})

it('the Assistant never runs on an agent of your own (#3643)', async () => {
  seedSession(store, null, 'a1', 'assistant')
  const { window, add, mgr } = await ownAgents()
  const agent = await add('Mine', 'no-such-program-here')
  for (const [method, params] of [['assistant.configure', { tool: agent.id }], ['agents.switchTool', { sessionId: 'a1', tool: agent.id }], ['agents.handoff', { sessionId: 'a1', tool: agent.id, deleteOld: false }]] as const)
    await expect(window.call(method, params), method).rejects.toThrow('The Assistant does not run on an agent of your own')
  store.settings.setLastPickedTool(agent.id)
  expect(mgr.toolRegistry.defaultToolFor(null)).not.toBe(agent.id)
})

it("asks the same right for agents.switchTool on an Assistant's session as for assistant.configure, here and on a linked computer", async () => {
  store.projects.addProject({ id: 'p1', path: dir, name: 'p1', trusted: true })
  seedSession(store, 'p1', 's1')
  seedSession(store, null, 'a1', 'assistant')
  storeMirror(withMachine(store)).replace('m1', 'sessions', [{ id: 'w1', kind: 'worker', name: 'w1', state: 'idle', askedBy: 'a9' }])
  const host = await hostForPrograms()
  const [script, window] = [await host.enter(limitedToken('token')), await host.window()]
  const pick = (sessionId: string) => ['agents.switchTool', { sessionId, tool: 'claude' }] as const
  for (const id of ['a1', 'm1.a9']) await expect(script.call(...pick(id)), id).rejects.toThrow('only the Centralu window')
  await expect(script.call(...pick('m1.w1'))).rejects.toThrow('not reachable right now')
  await expect(window.call(...pick('a1'))).resolves.toMatchObject({ id: 'a1' })
  await expect(script.call(...pick('s1'))).resolves.toMatchObject({ id: 's1' })
})

it('a window makes, pauses and deletes a schedule and hears of each change; a script reads the list and changes nothing (#3607)', async () => {
  store.projects.addProject({ id: 'p1', path: dir, name: 'p1', trusted: true })
  seedSession(store, 'p1', 's1')
  const host = await hostForPrograms()
  const [script, window] = [await host.enter(limitedToken('token')), await host.window()]
  const wanted = { text: 'Look at the build', sessionId: 's1', every: '0 9 * * *' }
  const made = await window.call<{ id: string }>('schedules.save', wanted)
  expect(made).toMatchObject({ text: wanted.text, to: { kind: 'session', sessionId: 's1' }, by: { kind: 'person' } })
  for (const [method, params] of [['schedules.save', wanted], ['schedules.act', { id: made.id, act: 'delete' }]] as const)
    await expect(script.call(method, params), method).rejects.toThrow(/only the Centralu window/i)
  await window.call('schedules.act', { id: made.id, act: 'pause' })
  expect(await script.call('schedules.list')).toMatchObject({ schedules: [{ id: made.id, paused: true }] })
  await window.call('schedules.act', { id: made.id, act: 'delete' })
  expect(await window.call('schedules.list')).toEqual({ schedules: [] })
  await eventually(() => window.frames.filter((f) => JSON.stringify(f).includes('schedules_changed')).length === 3)
})

it('two windows that allow and revoke at once lose nothing, and both hear of it; a revoke reaches every connection of that program alone', async () => {
  const host = await hostForPrograms()
  const [one, two] = [await host.window(), await host.window()]
  const [a, b] = await Promise.all([one.call<Allowed>('programs.allow', { name: 'A' }), two.call<Allowed>('programs.allow', { name: 'B' })])
  await eventually(() => heard(one) === 2 && heard(two) === 2)
  const ofA = [await host.enter(a.key), await host.enter(a.key)]
  const ofB = await host.enter(b.key)
  await ofB.call('sessions.list')
  const entering = host.enter(a.key)
  await Promise.all([one.call('programs.revoke', { programId: a.program.id }), two.call('programs.revoke', { programId: a.program.id })])
  expect(await Promise.all([...ofA, await entering].map((c) => c.closed))).toEqual([expect.stringMatching('4001'), expect.stringMatching('4001'), expect.stringMatching('4001')])
  await expect(ofB.call('sessions.list')).resolves.toEqual([])
  expect(await one.call('programs.list')).toEqual([{ ...b.program, connected: true }])
  host.hostUpdates.updates.setAutoApply(true)
  expect(host.hostUpdates.updateAtRest(), 'a connected program holds no update back').toBe(true)
  const before = heard(two)
  ofB.ws.close()
  await eventually(() => heard(two) > before)
  expect(await two.call('programs.list')).toEqual([{ ...b.program, connected: false }])
})

it('keeps for programs what their document names', () => {
  const names = [...programsDoc().matchAll(/^\| `([\w.]+)` \|/gm)].map((m) => m[1]!)
  expect(names).toHaveLength(9)
  const events = ['message_delta', 'turn_complete', 'state_change', 'error']
  for (const name of names) expect(name in RpcMethods || events.includes(name), name).toBe(true)
})
