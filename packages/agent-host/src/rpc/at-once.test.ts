import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const started = vi.hoisted(() => [] as string[])
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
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

const { assemble, link } = await import('../assembly.js')
const { Store } = await import('../dev-services/store.js')
const { Drain } = await import('../drain.js')
const { takeLaunchEnv } = await import('../lifecycle/launch-env.js')
const { seedSession } = await import('../links/links-world.test-helpers.js')
const { withMachine } = await import('../links/linked-pair.test-helpers.js')
const { storeMirror } = await import('../links/stored.js')
const { FakeAdapter } = await import('../sessions/manager.test-helpers.js')
const { realOs } = await import('../os/real.js')
const { removeTree, tempRoot } = await import('../temp-dir.test-helpers.js')
const { wire: wireTerminal } = await import('../terminal/index.js')
const { TEST_HOST_ENV } = await import('../updates/updates.test-helpers.js')
const { quietFor, SLOW } = await import('../../../../tooling/test-timing.js')

let dir = ''
let store: InstanceType<typeof Store>
beforeEach(() => {
  dir = tempRoot('cc-at-once-')
  store = new Store(':memory:')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  store.close()
  await removeTree(dir)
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
  const deps: Parameters<typeof assemble>[0] = {
    store,
    adapters: new Map([[adapter.tool, adapter]]),
    launch: takeLaunchEnv({}),
    build: 'test',
    token: 'token',
    httpSecret: 'secret',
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
  }
  let known = () => {}
  const pathKnown = new Promise<void>((r) => (known = r))
  const { router } = link(assemble(deps), deps, { selfName: () => 'here', stopHost: undefined, systemEnding: () => {}, pathKnown, hostToken: Promise.resolve({ elevated: null, logon: null }) })
  started.length = 0
  return { call: (method: string, params: unknown = {}) => router.handle(method, params), known: () => known(), detect }
}

it('answers what the first screen asks while the login shell has not answered, and starts no program for it (#3188)', async () => {
  const host = await hostWhosePathIsUnknown()
  const asked: [string, unknown?][] = [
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
  const answers = Object.fromEntries(await Promise.all(asked.map(async ([method, params]) => [method, await host.call(method, params)])))
  expect(answers).toMatchObject({ 'projects.list': [{ id: 'p1' }, { id: 'm1.far', unreachable: true }], 'sessions.list': [{ id: 's1' }], 'agents.known': [{ name: 'claude' }], 'machines.list': [{ id: 'm1', status: 'connecting' }] })
  expect(started).toEqual([])
  expect(host.detect).not.toHaveBeenCalled()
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
