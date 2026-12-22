import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { later } from '../kernel/later.js'
import { realOs } from '../os/real.js'
import { updatesHost } from './host-runtime.js'
import { AUTO_APPLY_UPDATES_KEY } from './update-switches.js'

vi.mock('@cc/protocol', async (actual) => ({ ...(await actual<typeof import('@cc/protocol')>()), APP_VERSION: '0.2.0-beta.4' }))

const stores: Store[] = []
afterEach(() => {
  for (const s of stores.splice(0)) s.close()
})

function hostUpdates(o: { build?: string; rows?: Record<string, string>; env?: Record<string, string>; adapters?: ReadonlyMap<ToolName, AgentAdapter>; cliUpdatesFolder?: string } = {}) {
  const store = new Store()
  stores.push(store)
  for (const [k, v] of Object.entries(o.rows ?? {})) store.settings.setAppSetting(k, v)
  const drain = { draining: false }
  const made = updatesHost({
    store,
    adapters: o.adapters ?? new Map(),
    push: () => {},
    env: o.env ?? {},
    build: o.build ?? 'abc1234',
    startedBy: 'app',
    keeperSource: undefined,
    installedCopy: '',
    cliUpdatesFolder: o.cliUpdatesFolder ?? '',
    runPastHost: async () => 0,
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
      hear: () => {},
    },
    asked: { updates: later('updates'), updateApply: later('apply'), updateAtRest: later('at rest') },
    activity: () => ({ sessions: [], terminals: 0, commandRuns: 0 }),
    drain,
  })
  return { follows: () => made.machinesFollow(), drain, agentVersions: made.agentVersions }
}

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

describe('which hosts update the agent CLIs (#2985)', () => {
  it.each([
    ['an installed build', {}, true],
    ['a build from source', { build: 'dev' }, false],
    ['a host in CI', { env: { CI: '1' } }, false],
    ['a host a test started', { env: { CC_UPDATES_OFFLINE: '1' } }, false],
    ['an installed build with the switch off', { rows: { 'agents.autoApplyVersions': 'false' } }, false],
  ])('%s', async (_, o, does) => {
    const update = vi.fn(async () => null)
    const adapter: Partial<AgentAdapter> = { tool: 'codex', update }
    const h = hostUpdates({ ...o, adapters: new Map([['codex', adapter as AgentAdapter]]) })
    h.agentVersions.start()
    await h.agentVersions.check(true)
    h.agentVersions.stop()
    expect(update).toHaveBeenCalledTimes(does ? 1 : 0)
  })

  it('has a start wait while an update that a host began still runs', async () => {
    const { files, paths, env } = realOs()
    const folder = files.mkdtempSync(paths.path.join(env.temp, 'cc-cli-updates-'))
    files.writeFileSync(paths.path.join(folder, 'codex.pid'), String(process.pid))
    vi.useFakeTimers()
    try {
      const h = hostUpdates({ cliUpdatesFolder: folder })
      const ready = vi.fn()
      const start = h.agentVersions.readyToStart('codex').then(ready)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(ready).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(60_000)
      await start
    } finally {
      vi.useRealTimers()
      files.rmSync(folder, { recursive: true, force: true })
    }
  })
})
