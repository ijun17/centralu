import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ToolName } from '@cc/protocol'
import { testHost } from '../test-host.js'
import type { AgentAdapter } from '../adapters/contract.js'
import { CODEX_DESCRIPTOR } from '../adapters/codex/descriptor.js'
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

function hostUpdates(o: { build?: string; rows?: Record<string, string>; env?: Record<string, string>; adapters?: ReadonlyMap<ToolName, AgentAdapter>; dataRoot?: string; tellAssistant?: (text: string, dedupeKey: string) => void } = {}) {
  const store = new Store()
  stores.push(store)
  for (const [k, v] of Object.entries(o.rows ?? {})) store.settings.setAppSetting(k, v)
  const drain = { draining: false }
  const made = updatesHost({
    store,
    preferences: testHost(store, new Map(), () => {}).preferences.store,
    adapters: o.adapters ?? new Map(),
    push: () => {},
    env: o.env ?? {},
    build: o.build ?? 'abc1234',
    startedBy: 'app',
    keeperSource: undefined,
    installedCopy: '',
    dataRoot: o.dataRoot ?? '',
    runPastHost: async () => 0,
    tellAssistant: o.tellAssistant ?? (() => {}),
    texts: { cliNotUpdated: (n) => `${n.label} ${n.installed}, newest ${n.newest}: ${n.why}` },
    family: 'posix',
    windows: () => 0,
    sessions: {
      signIns: { changed: () => {} },
      table: { listSessions: () => [] },
      processes: {
        sessionIdle: () => {
          throw new Error('no session runs here')
        },
        inputQueued: () => false,
        restartSession: async () => ({ resumed: false }),
      },
      sessionSettings: { noteAgentMoved: () => {}, noteAgentMoveFailed: () => {} },
      hear: () => {},
    },
    asked: { updates: later('updates'), updateApply: later('apply') },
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
  it('an installed build does while the switch is on; a build from source, a host in CI and one a test started never do', async () => {
    const updates = async (o: Parameters<typeof hostUpdates>[0]) => {
      const update = vi.fn(async () => null)
      const adapter: Partial<AgentAdapter> = { tool: 'codex', descriptor: CODEX_DESCRIPTOR, update }
      const h = hostUpdates({ ...o, adapters: new Map([['codex', adapter as AgentAdapter]]) })
      h.agentVersions.start()
      await h.agentVersions.check(true)
      h.agentVersions.stop()
      return update.mock.calls.length
    }
    expect(await updates({})).toBe(1)
    expect(await updates({ rows: { 'agents.autoApplyVersions': 'false' } })).toBe(0)
    expect(await updates({ build: 'dev' })).toBe(0)
    expect(await updates({ env: { CI: '1' } })).toBe(0)
    expect(await updates({ env: { CC_UPDATES_OFFLINE: '1' } })).toBe(0)
  })

  it('hands a failed update over under the installed version, so a newer release alone does not wake the Assistant again', async () => {
    let installed: string | null = '0.177.0'
    let newest = '0.179.0'
    vi.stubGlobal('fetch', async () => Response.json({ version: newest }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const told: string[][] = []
    const adapter: Partial<AgentAdapter> = {
      tool: 'codex',
      descriptor: CODEX_DESCRIPTOR,
      npm: { package: '@openai/codex', path: () => '/bin/codex' },
      installedVersion: async () => installed,
      update: async () => 'no permission',
    }
    const round = async () => {
      const before = told.length
      const h = hostUpdates({ adapters: new Map([['codex', adapter as AgentAdapter]]), tellAssistant: (...said) => told.push(said) })
      h.agentVersions.start()
      await vi.waitFor(() => expect(told.length).toBe(before + 1))
      h.agentVersions.stop()
    }
    try {
      await round()
      newest = '0.180.0'
      await round()
      installed = '0.179.0'
      await round()
      installed = null
      await round()
    } finally {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
    expect(told).toEqual([
      ['Codex 0.177.0, newest 0.179.0: no permission', 'cli-update:codex:0.177.0'],
      ['Codex 0.177.0, newest 0.180.0: no permission', 'cli-update:codex:0.177.0'],
      ['Codex 0.179.0, newest 0.180.0: no permission', 'cli-update:codex:0.179.0'],
      ['Codex null, newest 0.180.0: no permission', 'cli-update:codex:none'],
    ])
  })

  it('has a start wait while an update that a host began still runs', async () => {
    const { files, paths, env } = realOs()
    const dataRoot = files.mkdtempSync(paths.path.join(env.temp, 'cc-cli-updates-'))
    const folder = paths.path.join(dataRoot, 'cli-updates')
    files.mkdirSync(folder)
    files.writeFileSync(paths.path.join(folder, 'codex.pid'), String(process.pid))
    vi.useFakeTimers()
    try {
      const h = hostUpdates({ dataRoot })
      const ready = vi.fn()
      const start = h.agentVersions.readyToStart('codex').then(ready)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(ready).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(60_000)
      await start
    } finally {
      vi.useRealTimers()
      files.rmSync(dataRoot, { recursive: true, force: true })
    }
  })
})
