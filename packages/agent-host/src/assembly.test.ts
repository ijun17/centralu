import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setupOfDetection } from '@cc/protocol'
import { ToolSignIn } from './adapters/core/sign-in.js'
import { assemble, link } from './assembly.js'
import { Store } from './dev-services/store.js'
import { Drain } from './drain.js'
import { takeLaunchEnv } from './lifecycle/launch-env.js'
import { FakeAdapter } from './sessions/manager.test-helpers.js'
import { removeTree, tempRoot } from './temp-dir.test-helpers.js'
import { wire as wireTerminal } from './terminal/index.js'
import { TEST_HOST_ENV } from './updates/updates.test-helpers.js'

let dir = ''
let store: Store
beforeEach(() => {
  dir = tempRoot('cc-assembly-')
  store = new Store(':memory:')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  store.close()
  await removeTree(dir)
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

const assembled = (adapter: FakeAdapter = new FakeAdapter()) => {
  const deps = {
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
  return { host: assemble(deps), deps }
}

it('one door serves the pages of mini app views and of reports', async () => {
  const { host, deps } = assembled()
  const { server } = link(host, deps, { selfName: () => 'here', stopHost: undefined, systemEnding: () => {} })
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
  const { host } = assembled(adapter)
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
