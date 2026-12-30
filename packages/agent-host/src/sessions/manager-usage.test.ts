import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { NormalizedEvent, SessionInfo, ToolName, UsageHistory } from '@cc/protocol'
import { NO_LIMITS, type AgentAdapter } from '../adapters/contract.js'
import { openCodeUsageReader } from '../adapters/opencode/usage.js'
import { Store } from '../dev-services/store.js'
import { testHost, type TestHost } from '../test-host.js'
import { createRpcHandler } from '../rpc.js'
import { FakeAdapter, managerWorld, projectDirs } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

let store: Store
let adapter: FakeAdapter
let mgr: TestHost
let rpc: ReturnType<typeof createRpcHandler>

beforeEach(() => {
  ;({ store, adapter, mgr, rpc } = managerWorld())
})
const dir = projectDirs()
const addProject = () => trustedProject(rpc, dir('cc-usage-'))

const UNSHARED = 'the tool did not share its usage'

describe('agents.usage: limits and prompt cache figures', () => {
  const listed = async (id: string) =>
    ((await rpc('sessions.list', {})) as SessionInfo[]).find((x) => x.id === id)!

  it('answers the cache figures alone when the hub shows its own limits for this machine, and says which account it is logged in to (#726)', async () => {
    let reads = 0
    Object.assign(adapter, {
      listUsage: async () => (reads++, { plan: 'max', windows: [], daily: [] }),
      account: async () => ({ loggedIn: true, fingerprint: 'abc' }),
    })
    expect(await rpc('agents.usage', { tool: 'claude', limits: false })).toMatchObject({ supported: true, usage: null, cache: expect.anything() })
    expect(reads).toBe(0)
    expect(await rpc('agents.usage', { tool: 'claude' })).toMatchObject({ supported: true, usage: { plan: 'max' } })
    expect(reads).toBe(1)
    expect(await rpc('agents.account', { tool: 'claude' })).toEqual({ loggedIn: true, fingerprint: 'abc' })
    expect(await rpc('agents.account', { tool: 'codex' })).toEqual({ loggedIn: null, fingerprint: null })
  })

  it('marks only a tool with no way to report usage as notReported, not a read that failed (#1616)', async () => {
    Object.assign(adapter, { listUsage: async () => Promise.reject(new Error('not logged in')) })
    const failed = await rpc('agents.usage', { tool: 'claude' })
    expect(failed).toMatchObject({ supported: false, reason: 'not logged in' })
    expect(failed).not.toHaveProperty('notReported')
    Object.assign(adapter, { listUsage: undefined })
    expect(await rpc('agents.usage', { tool: 'claude' })).toMatchObject({
      supported: false,
      reason: 'Claude Code does not report usage limits',
      notReported: true,
    })
  })

  it("keeps the tool's own totals through a failed limits read, from the tool's own command, with the read's reason (#2459)", async () => {
    const totals = { scope: 'all time', rows: [{ id: 'input', label: 'Input', value: 5, unit: 'tokens' }] }
    let local: () => Promise<unknown> = async () => ({ totals })
    Object.assign(adapter, { listUsage: async () => Promise.reject(new Error(UNSHARED)), localUsage: () => local() })
    const failed = await rpc('agents.usage', { tool: 'claude' })
    expect(failed).toMatchObject({ supported: false, reason: UNSHARED, usage: { plan: null, windows: [], totals } })
    expect(failed).not.toHaveProperty('notReported')
    expect(failed).not.toHaveProperty('provisional')

    local = async () => ({ provisional: true })
    expect(await rpc('agents.usage', { tool: 'claude' })).toMatchObject({ supported: false, provisional: true, usage: { plan: null } })

    local = async () => Promise.reject(new Error('the command failed'))
    expect(await rpc('agents.usage', { tool: 'claude' })).toMatchObject({ supported: false, reason: UNSHARED, usage: null })
  })

  it('reads the limits once for asks that come together; a failure keeps the last good ones, and the next ask reads again (#2459)', async () => {
    let now = 1_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      let reads = 0
      let answer: (s: unknown) => void = () => {}
      const good = { plan: 'Pro', windows: [{ id: 'included', label: 'Included', percent: 40, resetsAt: null, scope: null }], daily: [] }
      const totals = { scope: 'all time', rows: [] }
      Object.assign(adapter, { listUsage: () => (reads++, new Promise((resolve) => (answer = resolve))), localUsage: async () => ({ totals }) })
      const asks = [rpc('agents.usage', { tool: 'claude' }), rpc('agents.usage', { tool: 'claude' })]
      await vi.waitFor(() => expect(reads).toBe(1))
      answer(good)
      for (const r of await Promise.all(asks)) expect(r).toMatchObject({ supported: true, usage: good })

      now += 61_000
      Object.assign(adapter, { listUsage: async () => (reads++, Promise.reject(new Error(UNSHARED))) })
      const failed = await rpc('agents.usage', { tool: 'claude' })
      expect(failed).toMatchObject({ supported: false, reason: UNSHARED, usage: good })
      expect(failed).not.toHaveProperty('usage.totals')
      now += 1_000
      expect(await rpc('agents.usage', { tool: 'claude' })).toMatchObject({ supported: false, reason: UNSHARED, usage: good })
      expect(reads).toBe(3)
    } finally {
      clock.mockRestore()
    }
  })

  it('answers a poll from the last reading of a tool whose read starts a process, until a session of it runs or the person looks; any other tool is read (#2904)', async () => {
    let now = 1_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      let reads = 0
      const good = { plan: 'Pro', windows: [{ id: 'weekly', label: 'Weekly', percent: 40, resetsAt: null, scope: null }], daily: [] }
      Object.assign(adapter, { usageReadStartsAProcess: true, listUsage: async () => (reads++, good) })
      const poll = () => rpc('agents.usage', { tool: 'claude', poll: true })

      expect(await poll()).toMatchObject({ supported: true, usage: good, readAgeMs: 0 })
      expect(reads).toBe(1)
      now += 5 * 60_000
      expect(await poll()).toMatchObject({ supported: true, usage: good, readAgeMs: 5 * 60_000 })
      expect(reads).toBe(1)

      expect(await rpc('agents.usage', { tool: 'claude' })).toMatchObject({ usage: good, readAgeMs: 0 })
      expect(reads).toBe(2)

      now += 5 * 60_000
      Object.assign(adapter, { usageReadStartsAProcess: undefined })
      await poll()
      expect(reads).toBe(3)
      Object.assign(adapter, { usageReadStartsAProcess: true })

      now += 5 * 60_000
      const p = await addProject()
      await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })
      expect(await poll()).toMatchObject({ usage: good, readAgeMs: 0 })
      expect(reads).toBe(4)
    } finally {
      clock.mockRestore()
    }
  })

  it('answers a poll with the last failed read of such a tool for half an hour instead of starting it again, and reads at once for the person (#2904)', async () => {
    let now = 1_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      let reads = 0
      let answer: () => Promise<unknown> = async () => Promise.reject(new Error(UNSHARED))
      Object.assign(adapter, { usageReadStartsAProcess: true, listUsage: () => (reads++, answer()) })
      expect(await rpc('agents.usage', { tool: 'claude', poll: true })).toMatchObject({ supported: false, reason: UNSHARED })
      now += 5 * 60_000
      expect(await rpc('agents.usage', { tool: 'claude', poll: true })).toMatchObject({ supported: false, reason: UNSHARED })
      expect(reads).toBe(1)
      const good = { plan: 'Pro', windows: [], daily: [] }
      answer = async () => good
      expect(await rpc('agents.usage', { tool: 'claude' })).toMatchObject({ supported: true, usage: good })
      now += 5 * 60_000
      expect(await rpc('agents.usage', { tool: 'claude', poll: true })).toMatchObject({ supported: true, usage: good, readAgeMs: 5 * 60_000 })
      expect(reads).toBe(2)

      answer = async () => Promise.reject(new Error(UNSHARED))
      await rpc('agents.usage', { tool: 'claude' })
      expect(reads).toBe(3)
      now += 29 * 60_000
      expect(await rpc('agents.usage', { tool: 'claude', poll: true })).toMatchObject({ supported: false, reason: UNSHARED, usage: good })
      expect(reads).toBe(3)
      now += 60_000
      await rpc('agents.usage', { tool: 'claude', poll: true })
      expect(reads).toBe(4)
    } finally {
      clock.mockRestore()
    }
  })

  it('a usage read refused as signed out tells the person once and makes agents.detect say signed out until the sign-in changes (#2903)', async () => {
    let stamp = 'signed-in-at-1'
    Object.assign(adapter, {
      detect: async () => ({ tool: 'claude', installed: true, loggedIn: true, detail: 'fake', signInStamp: stamp }),
      listUsage: async () => Promise.reject(Object.assign(new Error('Claude Code is not signed in.'), { code: 'not_logged_in' })),
    })
    const lost: unknown[] = []
    mgr.mail.view.hooks.set({ sessionGone: () => undefined, sessionChanged: () => undefined, signInLost: (tool, words) => void lost.push([tool, words]) })
    const host = createRpcHandler(mgr, new Map([['claude', adapter]]), { signIns: mgr.signIns })
    const claude = async () => ((await host('agents.detect', {})) as { name: string; loggedIn: boolean; setup?: { state: string } }[]).find((t) => t.name === 'claude')
    expect(await claude()).toMatchObject({ loggedIn: true, setup: { state: 'ready' } })
    expect(await host('agents.usage', { tool: 'claude' })).toMatchObject({ supported: false })
    expect(await claude()).toMatchObject({ loggedIn: false, setup: { state: 'signed_out' } })
    expect(lost).toEqual([['claude', { label: 'Claude Code', step: 'Run x login in a terminal.', by: 'usage' }]])
    stamp = 'signed-in-at-2'
    expect(await claude()).toMatchObject({ loggedIn: true, setup: { state: 'ready' } })
  })

  it('does not say a tool with no adapter reports no limits: nothing is known about it, so it is unknown (#1616)', async () => {
    const r = await rpc('agents.usage', { tool: 'cursor' })
    expect(r).toMatchObject({ supported: false, reason: 'cursor does not support usage queries', usage: null })
    expect(r).not.toHaveProperty('notReported')
  })

  it('has one definition of a tool that reports no limits: no listUsage, or one that answers no limits for the plan, read once a minute (#1623, #2459)', async () => {
    let now = 1_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      const totals = { scope: 'all time', rows: [{ id: 'input', label: 'Input', value: 5, unit: 'tokens' }] }
      const asks: unknown[] = []
      Object.assign(adapter, {
        listUsage: undefined,
        localUsage: async (ask?: unknown) => (asks.push(ask), { totals }),
      })
      const r = await rpc('agents.usage', { tool: 'claude' })
      expect(r).toMatchObject({ supported: false, notReported: true, usage: { plan: null, windows: [], daily: [], totals } })
      expect(r).toHaveProperty('reason', 'Claude Code does not report usage limits')
      expect(r).not.toHaveProperty('provisional')
      await rpc('agents.usage', { tool: 'claude' })
      expect(asks).toHaveLength(2)

      let reads = 0
      let answer: () => Promise<unknown> = async () => ({ plan: 'max', windows: [], daily: [] })
      Object.assign(adapter, { listUsage: () => (reads++, answer()) })
      const limited = await rpc('agents.usage', { tool: 'claude' })
      expect(limited).toMatchObject({ supported: true, usage: { plan: 'max' } })
      expect(limited).not.toHaveProperty('notReported')

      now += 61_000
      answer = async () => NO_LIMITS
      for (let i = 0; i < 2; i++) {
        expect(await rpc('agents.usage', { tool: 'claude' })).toMatchObject({
          supported: false,
          reason: 'Claude Code does not report usage limits',
          notReported: true,
          usage: { plan: null, windows: [], totals },
        })
      }
      expect(reads).toBe(2)

      now += 61_000
      answer = async () => Promise.reject(new Error(UNSHARED))
      const failed = await rpc('agents.usage', { tool: 'claude' })
      expect(failed).toMatchObject({ supported: false, reason: UNSHARED, usage: { plan: null, windows: [], totals } })
      expect(failed).not.toHaveProperty('notReported')
    } finally {
      clock.mockRestore()
    }
  })

  it('says a tool with no limits of its own as one with none, its totals read on each ask, its providers on the answer (#2462)', async () => {
    const totals = { scope: 'all time', rows: [{ id: 'input', label: 'Input', value: 5, unit: 'tokens' }] }
    const asks: unknown[] = []
    let local: unknown = { totals }
    let reads = 0
    const providers = [{ id: 'github-copilot', label: 'GitHub Copilot', plan: null, windows: [] }]
    Object.assign(adapter, {
      listUsage: async () => (reads++, { ...NO_LIMITS, providers }),
      localUsage: async (ask?: unknown) => (asks.push(ask), local),
    })
    const r = await rpc('agents.usage', { tool: 'claude' })
    expect(r).toMatchObject({ supported: false, notReported: true, reason: 'Claude Code does not report usage limits', usage: { plan: null, providers, totals } })
    expect(r).not.toHaveProperty('provisional')
    local = { totals: { ...totals, asOf: 7 }, provisional: true }
    expect(await rpc('agents.usage', { tool: 'claude', settle: true })).toMatchObject({ notReported: true, provisional: true, usage: { providers, totals: { asOf: 7 } } })
    expect(reads).toBe(1)
    expect(asks[1]).toMatchObject({ settle: true })
    local = {}
    expect(await rpc('agents.usage', { tool: 'claude' })).toMatchObject({ notReported: true, usage: { plan: null, windows: [], providers } })
  })

  it('says no limits with no providers and no command of its own as a tool with no listUsage: no snapshot at all (#2459)', async () => {
    Object.assign(adapter, { listUsage: async () => NO_LIMITS, localUsage: undefined })
    expect(await rpc('agents.usage', { tool: 'claude' })).toEqual(expect.objectContaining({ supported: false, notReported: true, usage: null }))
  })

  it('carries the providers on an empty snapshot for a tool with no command of its own (#2462)', async () => {
    const providers = [{ id: 'openai', label: 'ChatGPT', plan: null, windows: [{ id: 'secondary', label: '1w', percent: 4, resetsAt: null, scope: null }] }]
    Object.assign(adapter, { listUsage: async () => ({ ...NO_LIMITS, providers }), localUsage: undefined })
    const r = await rpc('agents.usage', { tool: 'claude' })
    expect(r).toEqual(expect.objectContaining({ supported: false, notReported: true, usage: { plan: null, windows: [], daily: [], providers } }))
    expect((await mgr.toolQueries.usageFor('claude')).usage).toEqual({ plan: null, windows: [], daily: [], providers })
  })

  it('passes a provisional answer through, and asks the adapter to settle when the screen does (#1623)', async () => {
    const asks: unknown[] = []
    const totals = { scope: 'all time', rows: [] }
    Object.assign(adapter, {
      listUsage: undefined,
      localUsage: async (ask?: { settle?: boolean }) => (asks.push(ask), ask?.settle ? { totals } : { provisional: true }),
    })
    const first = await rpc('agents.usage', { tool: 'claude' })
    expect(first).toMatchObject({ notReported: true, provisional: true, usage: { plan: null } })
    expect(first).not.toHaveProperty('usage.totals')
    const settled = await rpc('agents.usage', { tool: 'claude', settle: true })
    expect(settled).toMatchObject({ notReported: true, usage: { totals } })
    expect(settled).not.toHaveProperty('provisional')
    expect(asks).toEqual([{ settle: undefined }, { settle: true }])
  })

  it('keeps the totals a read produced, and after a restart answers them at once with the time they were read (#1623)', async () => {
    const read = { scope: 'all time', asOf: 1_700_000_000_000, rows: [{ id: 'sessions', label: 'Sessions', value: 1204, unit: 'count' }] }
    Object.assign(adapter, { listUsage: undefined, localUsage: async () => ({ totals: read }) })
    await rpc('agents.usage', { tool: 'claude' })
    const saved = vi.spyOn(store.usage, 'saveLocalTotals')
    await rpc('agents.usage', { tool: 'claude' })
    expect(saved).not.toHaveBeenCalled()
    expect(store.usage.localTotals('claude')).toEqual(read)

    const seeds: unknown[] = []
    const slow = new FakeAdapter()
    Object.assign(slow, {
      listUsage: undefined,
      localUsage: async (ask?: { seed?: { totals?: unknown } }) => (seeds.push(ask?.seed?.totals), ask?.seed ?? { provisional: true }),
    })
    const adapters = new Map<ToolName, AgentAdapter>([['claude', slow]])
    const next = testHost(store, adapters, () => {})
    const handler = createRpcHandler(next, adapters)
    const restored = (await handler('agents.usage', { tool: 'claude' })) as { usage: { totals: unknown }; provisional?: boolean }
    expect(restored.usage.totals).toEqual(read)
    expect(restored).not.toHaveProperty('provisional')
    await handler('agents.usage', { tool: 'claude' })
    expect(seeds).toEqual([read, undefined])
    await next.tenure.disposeAll()
  })

  it('tells the screen an old answer is being read again, and a settle brings the new totals with their new time, after a restart or not (#1623)', async () => {
    const stats = (sessions: number) => JSON.stringify({ sessions, prompts: 9, tokens: { input: 1, output: 1, cache: { read: 0, write: 0 } }, cost: 0 })
    const inRows = (sessions: number) => expect.arrayContaining([expect.objectContaining({ id: 'sessions', value: sessions }), expect.objectContaining({ id: 'prompts', value: 9 })])
    let clock = 1_000_000
    let release: (out: string) => void = () => {}
    const runs: string[] = []
    const run = (): Promise<string> => new Promise((resolve) => ((release = resolve), runs.push('run')))
    const world = (reader: ReturnType<typeof openCodeUsageReader>) => {
      const a = new FakeAdapter()
      Object.assign(a, { listUsage: undefined, localUsage: reader })
      const adapters = new Map<ToolName, AgentAdapter>([['claude', a]])
      const m = testHost(store, adapters, () => {})
      return { ask: createRpcHandler(m, adapters), m }
    }
    const sessionsOf = (r: unknown) => (r as { usage: { totals: { asOf: number; rows: { id: string; value: number }[] } } }).usage.totals
    const first = world(openCodeUsageReader(run, () => clock))
    const firstRead = first.ask('agents.usage', { tool: 'claude', settle: true })
    await vi.waitFor(() => expect(runs).toHaveLength(1))
    release(stats(28))
    expect(sessionsOf(await firstRead)).toMatchObject({ asOf: clock, rows: inRows(28) })

    clock += 10 * 60_000
    const oldAt = sessionsOf(await first.ask('agents.usage', { tool: 'claude' })).asOf
    const stale = (await first.ask('agents.usage', { tool: 'claude' })) as { provisional?: boolean }
    expect(stale.provisional).toBe(true)
    await vi.waitFor(() => expect(runs).toHaveLength(2))
    const settled = first.ask('agents.usage', { tool: 'claude', settle: true })
    clock += 12_000
    release(stats(30))
    const fresh = (await settled) as { provisional?: boolean }
    expect(fresh.provisional).toBeUndefined()
    expect(sessionsOf(fresh)).toMatchObject({ asOf: clock, rows: inRows(30) })
    expect(sessionsOf(fresh).asOf).toBeGreaterThan(oldAt)
    expect(store.usage.localTotals('claude')?.asOf).toBe(clock)
    await first.m.tenure.disposeAll()

    clock += 86_400_000
    const second = world(openCodeUsageReader(run, () => clock))
    const kept = (await second.ask('agents.usage', { tool: 'claude' })) as { provisional?: boolean }
    expect(kept.provisional).toBe(true)
    expect(sessionsOf(kept)).toMatchObject({ asOf: clock - 86_400_000, rows: inRows(30) })
    await vi.waitFor(() => expect(runs).toHaveLength(3))
    const settledAgain = second.ask('agents.usage', { tool: 'claude', settle: true })
    release(stats(31))
    expect(sessionsOf(await settledAgain)).toMatchObject({ asOf: clock, rows: inRows(31) })
    await second.m.tenure.disposeAll()
  })

  it('does not keep a provisional answer, nor totals that say nothing of when they were read (#1623)', async () => {
    Object.assign(adapter, {
      listUsage: undefined,
      localUsage: async () => ({ provisional: true, totals: { scope: 'all time', asOf: 5, rows: [] } }),
    })
    await rpc('agents.usage', { tool: 'claude' })
    expect(store.usage.localTotals('claude')).toBeNull()
    Object.assign(adapter, { localUsage: async () => ({ totals: { scope: 'all time', rows: [] } }) })
    await rpc('agents.usage', { tool: 'claude' })
    expect(store.usage.localTotals('claude')).toBeNull()
  })

  it('answers with the totals even when the store cannot keep them (#1623)', async () => {
    const read = { scope: 'all time', asOf: 9, rows: [] }
    Object.assign(adapter, { listUsage: undefined, localUsage: async () => ({ totals: read }) })
    vi.spyOn(store.usage, 'saveLocalTotals').mockImplementation(() => {
      throw new Error('disk full')
    })
    expect(await rpc('agents.usage', { tool: 'claude' })).toMatchObject({ notReported: true, usage: { totals: read } })
  })

  it('runs no command for a tool with no limits when only the cache is wanted, and survives one that throws (#1623)', async () => {
    let runs = 0
    Object.assign(adapter, {
      listUsage: undefined,
      localUsage: async () => {
        runs++
        throw new Error('boom')
      },
    })
    expect(await rpc('agents.usage', { tool: 'claude', limits: false })).toMatchObject({ notReported: true, usage: null })
    expect(runs).toBe(0)
    expect(await rpc('agents.usage', { tool: 'claude' })).toMatchObject({ supported: false, notReported: true, usage: null })
    expect(runs).toBe(1)
  })

  it('counts each model request into the prompt cache figures agents.usage answers with', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    const h = adapter.handleOf(s.id)!
    const emit = (e: NormalizedEvent) => (h as unknown as { emit: (e: NormalizedEvent) => void }).emit(e)
    const tokens = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0 }

    emit({ type: 'usage_update', sessionId: s.id, tokens, request: { inputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 30_000 } })
    emit({ type: 'usage_update', sessionId: s.id, tokens, request: { inputTokens: 5, cacheReadTokens: 30_000, cacheCreationTokens: 500 } })
    emit({ type: 'usage_update', sessionId: s.id, tokens })
    await listed(s.id)

    const r = (await rpc('agents.usage', { tool: 'claude' })) as { cache?: { writes: boolean; windows: { id: string; requests: number; cacheReadTokens: number; cacheCreationTokens: number; rebuilds: number; sessions: { sessionId: string; name: string }[] }[] } }
    expect(r.cache?.writes).toBe(true)
    const five = r.cache!.windows.find((w) => w.id === '5h')!
    expect(five).toMatchObject({ requests: 2, cacheReadTokens: 30_000, cacheCreationTokens: 30_500, rebuilds: 1 })
    expect(five.sessions).toMatchObject([{ sessionId: s.id, name: 'New session' }])
  })

  it('keeps the counted requests per hour and answers usage.history with them; a purge takes that session rows', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 9, 27, 12, 0) })
    onTestFinished(() => void vi.useRealTimers())
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    const emit = (e: NormalizedEvent) => (adapter.handleOf(s.id)! as unknown as { emit: (e: NormalizedEvent) => void }).emit(e)
    const tokens = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0 }
    emit({ type: 'usage_update', sessionId: s.id, tokens, request: { inputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 30_000, outputTokens: 70, cacheTtl: '1h' } })
    emit({ type: 'usage_update', sessionId: s.id, tokens, request: { inputTokens: 5, cacheReadTokens: 30_000, cacheCreationTokens: 500, outputTokens: 30 } })
    const history = async (by: 'session' | 'project') =>
      (await rpc('usage.history', { from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 3_600_000).toISOString(), groupBy: 'day', by })) as UsageHistory

    const bySession = await history('session')
    expect(bySession.rows).toMatchObject([
      { key: s.id, name: 'New session', requests: 2, inputTokens: 10, cacheReadTokens: 30_000, cacheCreationTokens: 30_500, cacheCreation1hTokens: 30_000, outputTokens: 100, rebuilds: 1, rebuildCauses: { cold_start: 1 } },
    ])
    expect((await history('project')).rows).toMatchObject([{ key: p.id }])

    const next = testHost(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), () => {})
    const restored = (await createRpcHandler(next, new Map<ToolName, AgentAdapter>([['claude', adapter]]))('agents.usage', { tool: 'claude' })) as { cache: { windows: { id: string; requests: number }[] } }
    expect(restored.cache.windows.find((w) => w.id === 'today')!.requests).toBe(2)
    await next.tenure.disposeAll()

    await rpc('agents.deleteSession', { sessionId: s.id })
    expect((await history('session')).rows).toHaveLength(1)
    emit({ type: 'usage_update', sessionId: s.id, tokens, request: { inputTokens: 7, cacheReadTokens: 0 } })
    await rpc('trash.purge', { sessionId: s.id })
    expect((await history('session')).rows).toEqual([])
  })

  it('deleting it for good takes the usage rows too, also what was counted a moment before', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    const tokens = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0 }
    ;(adapter.handleOf(s.id)! as unknown as { emit: (e: NormalizedEvent) => void }).emit({ type: 'usage_update', sessionId: s.id, tokens, request: { inputTokens: 7, cacheReadTokens: 0 } })
    await rpc('agents.deleteSession', { sessionId: s.id })
    await rpc('trash.purge', { sessionId: s.id })
    const range = { from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 3_600_000).toISOString(), groupBy: 'day', by: 'session' }
    expect(((await rpc('usage.history', range)) as UsageHistory).rows).toEqual([])
    expect(store.usage.buckets(0, Date.now() + 3_600_000)).toEqual([])
  })

  it('names why each rebuild happened from what the host saw in that session', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    const tokens = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0 }
    const rebuild = async () => {
      const h = adapter.handleOf(s.id)!
      ;(h as unknown as { emit: (e: NormalizedEvent) => void }).emit({
        type: 'usage_update',
        sessionId: s.id,
        tokens,
        request: { inputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 30_000 },
      })
      await listed(s.id)
    }
    const causes = async () => {
      const r = (await rpc('agents.usage', { tool: 'claude' })) as { cache: { windows: { rebuildCauses?: Record<string, number> }[] } }
      return r.cache.windows[0]!.rebuildCauses
    }

    await rebuild()
    expect(await causes()).toEqual({ cold_start: 1 })

    await rpc('agents.updateSettings', { sessionId: s.id, model: 'some-other-model' })
    await rebuild()
    expect(await causes()).toEqual({ cold_start: 1, model_change: 1 })

    const h = adapter.handleOf(s.id)!
    ;(h as unknown as { emit: (e: NormalizedEvent) => void }).emit({ type: 'compaction', sessionId: s.id, failed: false })
    await rebuild()
    expect(await causes()).toEqual({ cold_start: 1, model_change: 1, compaction: 1 })

    await rpc('agents.restartSession', { sessionId: s.id })
    await rebuild()
    expect(await causes()).toEqual({ cold_start: 1, model_change: 1, compaction: 1, new_process: 1 })

    await mgr.processes.restartSession(s.id, 'thread_restart')
    await rebuild()
    expect(await causes()).toEqual({ cold_start: 1, model_change: 1, compaction: 1, new_process: 1, thread_restart: 1 })
  })
})
