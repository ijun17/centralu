import { afterEach, describe, expect, it, vi } from 'vitest'
import { Store } from '../dev-services/store.js'
import { later } from '../kernel/later.js'
import { updatesHost } from './host-runtime.js'
import { AUTO_APPLY_UPDATES_KEY } from './update-switches.js'

// A release: a source tree's placeholder version never updates anything by itself (#1501), whatever the switches say
vi.mock('@cc/protocol', async (actual) => ({ ...(await actual<typeof import('@cc/protocol')>()), APP_VERSION: '0.2.0-beta.4' }))

const stores: Store[] = []
afterEach(() => {
  for (const s of stores.splice(0)) s.close()
})

/** The host's updates as the host makes them, from a store with `rows` saved; nothing here runs a session */
function hostUpdates(o: { build?: string; rows?: Record<string, string> } = {}) {
  const store = new Store()
  stores.push(store)
  for (const [k, v] of Object.entries(o.rows ?? {})) store.settings.setAppSetting(k, v)
  const drain = { draining: false }
  const made = updatesHost({
    store,
    adapters: new Map(),
    push: () => {},
    env: {},
    build: o.build ?? 'abc1234',
    startedBy: 'app',
    keeperSource: undefined,
    installedCopy: '',
    family: 'posix',
    windows: () => 0,
    sessions: {
      table: { listSessions: () => [] },
      processes: {
        sessionIdle: () => {
          throw new Error('no session runs here')
        },
        restartSession: async () => ({ resumed: false }),
      },
      sessionSettings: { noteAgentMoved: () => {}, noteAgentMoveFailed: () => {} },
      toolQueries: { forgetModels: () => {} },
      hear: () => {},
    },
    asked: { updates: later('updates'), updateApply: later('apply'), updateAtRest: later('at rest') },
    activity: () => ({ sessions: [], terminals: 0, commandRuns: 0 }),
    drain,
  })
  return { follows: () => made.machinesFollow(), drain }
}

// #1508: the hub's Automatic updates bring its linked machines to its version, by the same rule as its own install (hubUpdatesMachines)
describe("the hub's linked machines follow its updates", () => {
  const on = { [AUTO_APPLY_UPDATES_KEY]: 'true' }

  it('from a release with Automatic updates on, until the host drains to stop', () => {
    const h = hostUpdates({ rows: on })
    expect(h.follows()).toBe(true)
    h.drain.draining = true
    expect(h.follows()).toBe(false)
  })

  it('not with Automatic updates turned off, and not from a build from source', () => {
    expect(hostUpdates({ rows: { [AUTO_APPLY_UPDATES_KEY]: 'false' } }).follows()).toBe(false)
    expect(hostUpdates({ build: 'dev', rows: on }).follows()).toBe(false)
  })
})
