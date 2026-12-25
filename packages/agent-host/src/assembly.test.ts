import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setupOfDetection } from '@cc/protocol'
import { ToolSignIn } from './adapters/core/sign-in.js'
import { assemble, link } from './assembly.js'
import { Store } from './dev-services/store.js'
import { Drain } from './drain.js'
import type { HostToken } from './elevation.js'
import { takeLaunchEnv } from './lifecycle/launch-env.js'
import { withMachine } from './links/linked-pair.test-helpers.js'
import { seedSession } from './links/links-world.test-helpers.js'
import { storeMirror } from './links/stored.js'
import { realOs } from './os/real.js'
import { FakeAdapter } from './sessions/manager.test-helpers.js'
import { removeTree, tempRoot } from './temp-dir.test-helpers.js'
import { wire as wireTerminal } from './terminal/index.js'
import { TEST_HOST_ENV } from './updates/updates.test-helpers.js'
import { quietFor, SLOW } from '../../../tooling/test-timing.js'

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
beforeEach(() => {
  dir = tempRoot('cc-assembly-')
  store = new Store(':memory:')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  store.close()
  await removeTree(dir)
})

const hostOn = (adapter: FakeAdapter): Parameters<typeof assemble>[0] => ({
  store,
  adapters: new Map([[adapter.tool, adapter]]),
  launch: takeLaunchEnv({}),
  build: 'test',
  token: 'token',
  port: 0,
  listening: () => undefined,
  events: () => {},
  screens: () => {},
  terminal: wireTerminal(),
  keeperOpts: {},
  env: TEST_HOST_ENV,
  dataRoot: dir,
  themesFolder: `${dir}/themes`,
  drain: new Drain(),
})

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
  const { server } = link(host, deps, { selfName: () => 'here', stopHost: undefined, systemEnding: () => {}, pathKnown: Promise.resolve(), hostToken: Promise.resolve({ elevated: null, logon: null }) })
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
  const { router } = link(assemble(deps), deps, { selfName: () => 'here', stopHost: undefined, systemEnding: () => {}, pathKnown, hostToken: Promise.resolve({ elevated: null, logon: null }) })
  started.length = 0
  return { call: (method: string, params: unknown = {}) => router.handle(method, params), known: () => known(), detect }
}

const FIRST_SCREEN: [string, unknown?][] = [
  ['projects.list', { withoutGit: true }],
  ['sessions.list'],
  ['grid.get', { tagged: true }],
  ['agents.known'],
  ['prefs.get'],
  ['apps.list'],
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
