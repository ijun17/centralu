import { tmpdir } from 'node:os'
import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_AUTO_COMPACT, autoCompactOf, nudgeShares, readAutoCompact } from '@cc/protocol'
import type { SessionHandle } from '../../adapters/contract.js'
import { FakeHandle, managerWorld } from '../manager.test-helpers.js'
import { trustedProject } from '../trusted-project.test-helpers.js'
import { ModelWindows, autoCompactTokens } from './auto-compact.js'

const on = DEFAULT_AUTO_COMPACT

describe('autoCompactTokens', () => {
  it('is 65% of the window by default: 130k of a 200k model, 650k of a 1M one', () => {
    expect(autoCompactTokens(on, 200_000)).toBe(130_000)
    expect(autoCompactTokens(on, 1_000_000)).toBe(650_000)
    expect(autoCompactTokens({ controlled: true, share: 0.2, idleShare: 0.3, nudge: true, nudgeFirst: 0.3, nudgeSecond: null }, 128_000)).toBe(25_600)
    expect(autoCompactTokens({ controlled: true, share: 0.6, idleShare: 0.3, nudge: true, nudgeFirst: 0.3, nudgeSecond: null }, 258_400)).toBe(155_040)
    expect(autoCompactTokens({ controlled: true, share: 0.2, idleShare: 0.3, nudge: true, nudgeFirst: 0.3, nudgeSecond: null }, 1)).toBe(1)
  })

  it("passes nothing when Centralu does not control it, or the model's window is not known", () => {
    expect(autoCompactTokens({ controlled: false, share: 0.6, idleShare: 0.3, nudge: true, nudgeFirst: 0.3, nudgeSecond: null }, 200_000)).toBeNull()
    expect(autoCompactTokens(on, null)).toBeNull()
    expect(autoCompactTokens(on, 0)).toBeNull()
  })
})

describe('the setting as stored', () => {
  it('reads as on at 65% for a record from before it, and field by field otherwise', () => {
    expect(autoCompactOf({})).toEqual({ controlled: true, share: 0.65, idleShare: 0.4, nudge: true, nudgeFirst: 0.45, nudgeSecond: null })
    expect(readAutoCompact({ controlled: false })).toEqual({ controlled: false, share: 0.65, idleShare: 0.4, nudge: true, nudgeFirst: 0.45, nudgeSecond: null })
    expect(readAutoCompact({ share: 0.75 })).toEqual({ controlled: true, share: 0.75, idleShare: 0.4, nudge: true, nudgeFirst: 0.45, nudgeSecond: null })
    expect(readAutoCompact({ share: 5 }).share).toBe(0.95)
    expect(readAutoCompact({ share: 0.01 }).share).toBe(0.2)
    expect(readAutoCompact({ controlled: 'no', share: 'half' })).toEqual({ controlled: true, share: 0.65, idleShare: 0.4, nudge: true, nudgeFirst: 0.45, nudgeSecond: null })
    expect(readAutoCompact('x')).toEqual({ controlled: true, share: 0.65, idleShare: 0.4, nudge: true, nudgeFirst: 0.45, nudgeSecond: null })
  })

  it('keeps the values a person chose, and the reminders default to 45% and 10 points under the share', () => {
    const chosen = { controlled: true, share: 0.6, idleShare: 0.3, nudge: true, nudgeFirst: 0.3, nudgeSecond: null }
    expect(readAutoCompact(chosen)).toEqual(chosen)
    expect(nudgeShares(DEFAULT_AUTO_COMPACT)).toEqual({ first: 0.45, second: 0.55 })
    expect(nudgeShares({ ...DEFAULT_AUTO_COMPACT, share: 0.7 }).second).toBe(0.6)
  })
})

describe('ModelWindows', () => {
  const settings = () => {
    const values = new Map<string, string>()
    return { appSetting: (k: string) => values.get(k) ?? null, setAppSetting: (k: string, v: string) => void values.set(k, v) }
  }
  const m = (model: string | null, tool: 'claude' | 'codex' = 'codex', projectId: string | null = 'p1') => ({ tool, model, projectId })

  const full = (window: number, model?: string) => ({ window, ...(model ? { model } : {}) })
  const limited = (window: number, model: string) => ({ window, model, capped: true })

  it("keeps a window per tool and model, across a restart of the host, and none for a model nobody has read", () => {
    const store = settings()
    new ModelWindows(store).shareWindow(m('gpt-5.6'), full(258_400))
    const again = new ModelWindows(store)
    expect(again.of(m('gpt-5.6'))).toBe(258_400)
    expect(again.of(m('gpt-5.5'))).toBeNull()
    expect(again.of(m('gpt-5.6', 'claude'))).toBeNull()
  })

  it("keeps a default model's window per project: the default differs between them", () => {
    const w = new ModelWindows(settings())
    w.shareWindow(m(null, 'codex', 'p1'), full(400_000))
    expect(w.of(m(null, 'codex', 'p1'))).toBe(400_000)
    expect(w.of(m(null, 'codex', 'p2'))).toBeNull()
  })

  it("follows a model switch: the new model has its own window, not the old one's", () => {
    const w = new ModelWindows(settings())
    w.shareWindow(m('sonnet', 'claude'), full(200_000, 'claude-sonnet-5-6'))
    expect(w.of(m('sonnet[1m]', 'claude'))).toBeNull()
  })

  it("takes the model's own window as it is told, larger or smaller than the one known", () => {
    const w = new ModelWindows(settings())
    for (const window of [1_000_000, 272_000, 400_000]) {
      expect(w.shareWindow(m('gpt-5.6'), full(window))).toBe(window)
      expect(w.of(m('gpt-5.6'))).toBe(window)
    }
  })

  describe('a reading that may be only the limit the tool works with (#1553, #3194)', () => {
    const claude = m('opus', 'claude')

    it("teaches no window: a made-up 400k of the CLI's `auto` setting is shown and not kept", () => {
      const w = new ModelWindows(settings())
      expect(w.shareWindow(claude, limited(400_000, 'claude-opus-5-6'))).toBe(400_000)
      expect(w.of(claude)).toBeNull()
      expect(w.shareWindow(claude, full(1_000_000, 'claude-opus-5-6'))).toBe(1_000_000)
      expect(w.shareWindow(claude, limited(400_000, 'claude-opus-5-6'))).toBe(1_000_000)
      expect(w.of(claude)).toBe(1_000_000)
    })

    it('drops what was known of the name when it now stands for another model, across a restart of the host too', () => {
      const store = settings()
      new ModelWindows(store).shareWindow(claude, full(1_000_000, 'claude-opus-5-6'))
      const w = new ModelWindows(store)
      expect(w.shareWindow(claude, limited(200_000, 'claude-opus-6'))).toBe(200_000)
      expect(w.of(claude)).toBeNull()
      expect(new ModelWindows(store).of(claude)).toBeNull()
    })

    it("a window an earlier build kept with a model's name may be such a limit and is not used; one kept without a name is", () => {
      const store = settings()
      store.setAppSetting('model_window:claude:opus', JSON.stringify({ window: 400_000, model: 'claude-opus-5-6' }))
      store.setAppSetting('model_window:codex:gpt-5.6', JSON.stringify({ window: 258_400, model: null }))
      const w = new ModelWindows(store)
      expect(w.of(claude)).toBeNull()
      expect(w.of(m('gpt-5.6'))).toBe(258_400)
    })
  })
})

describe('what a session is launched with', () => {
  let world: ReturnType<typeof managerWorld>
  beforeEach(() => {
    world = managerWorld()
    world.mgr.preferences.store.setUiPreferences({ autoCompact: { share: 0.6, idleShare: 0.3, nudgeFirst: 0.3 } })
    Object.assign(world.codexAdapter.capabilities, { backgroundTasks: true })
  })
  const create = async () => {
    const p = (await trustedProject(world.rpc, tmpdir())) as { id: string }
    return (await world.rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'codex', model: 'gpt-5.6' })) as { id: string }
  }
  const handle = (id: string) => world.codexAdapter.handleOf(id) as FakeHandle & SessionHandle

  it('passes nothing at the first start of a model nobody has read a window from, and the value at the next start', async () => {
    const s = await create()
    expect(world.codexAdapter.lastOpts?.autoCompactTokens).toBeUndefined()

    handle(s.id).emitContext(10_000, 258_400)
    expect(await world.mgr.processes.sleepSession(s.id)).toBe(true)
    await world.mgr.processes.resumeSession(s.id)
    expect(world.codexAdapter.lastOpts?.autoCompactTokens).toBe(155_040)
  })

  it("a Codex session reports the model's own window: a smaller one replaces the known window, and the next start passes the share of it", async () => {
    const s = await create()
    handle(s.id).emitContext(10_000, 1_000_000)
    expect(await world.mgr.processes.sleepSession(s.id)).toBe(true)
    await world.mgr.processes.resumeSession(s.id)
    expect(world.codexAdapter.lastOpts?.autoCompactTokens).toBe(600_000)

    handle(s.id).emitContext(10_000, 272_000)
    expect(await world.mgr.processes.sleepSession(s.id)).toBe(true)
    await world.mgr.processes.resumeSession(s.id)
    expect(world.codexAdapter.lastOpts?.autoCompactTokens).toBe(163_200)
  })

  it("a tool that takes a largest point (Claude's) is started with it while the model's window is not known, and with the share once it is (#3194)", async () => {
    Object.assign(world.codexAdapter, { largestCompactTokens: 1_000_000 })
    const s = await create()
    expect(world.codexAdapter.lastOpts?.autoCompactTokens).toBe(1_000_000)
    handle(s.id).emitContext(10_000, 400_000, 'opus', undefined, true)
    await create()
    expect(world.codexAdapter.lastOpts?.autoCompactTokens).toBe(1_000_000)
    handle(s.id).emitContext(10_000, 1_000_000, 'opus')
    await create()
    expect(world.codexAdapter.lastOpts?.autoCompactTokens).toBe(600_000)

    await world.rpc('prefs.set', { patch: { autoCompact: { controlled: false } } })
    await create()
    expect(world.codexAdapter.lastOpts?.autoCompactTokens).toBeUndefined()
  })

  it('what the session menu is told is what the next start passes (agents.autoCompact)', async () => {
    const s = await create()
    expect(await world.rpc('agents.autoCompact', { sessionId: s.id })).toEqual({ controlled: true, share: 0.6, tokens: null })
    handle(s.id).emitContext(10_000, 200_000)
    expect(await world.rpc('agents.autoCompact', { sessionId: s.id })).toEqual({ controlled: true, share: 0.6, tokens: 120_000 })
    expect(await world.mgr.processes.sleepSession(s.id)).toBe(true)
    await world.mgr.processes.resumeSession(s.id)
    expect(world.codexAdapter.lastOpts?.autoCompactTokens).toBe(120_000)

    await world.rpc('agents.updateSettings', { sessionId: s.id, model: 'gpt-5.7' })
    expect(await world.rpc('agents.autoCompact', { sessionId: s.id })).toEqual({ controlled: true, share: 0.6, tokens: null })

    await world.rpc('prefs.set', { patch: { autoCompact: { controlled: false } } })
    expect(await world.rpc('agents.autoCompact', { sessionId: s.id })).toMatchObject({ controlled: false, tokens: null })
  })

  describe('the context a session shows is against the full window of its model (#1553)', () => {
    const shown = (id: string) => world.mgr.table.listSessions().find((x) => x.id === id)!.context
    const restarted = async (id: string, used: number, window: number, model?: string) => {
      handle(id).emitContext(used, window, model)
      expect(await world.mgr.processes.sleepSession(id)).toBe(true)
      await world.mgr.processes.resumeSession(id)
    }
    const lastUpdate = () => world.events.filter((e) => e.type === 'context_update').at(-1)

    it("Claude with the control on: the CLI's 633k is told as the 1M model's window, with the point the CLI says it compacts at", async () => {
      const s = await create()
      await restarted(s.id, 10_000, 1_000_000, 'opus-1m')
      expect(world.codexAdapter.lastOpts?.autoCompactTokens).toBe(600_000)
      handle(s.id).emitContext(304_000, 633_000, 'opus-1m', 600_000, true)
      expect(shown(s.id)).toEqual({ used: 304_000, window: 1_000_000, exactness: 'exact', compactAt: 600_000 })
      expect(lastUpdate()).toMatchObject({ used: 304_000, window: 1_000_000, compactAt: 600_000 })
      expect(lastUpdate()).not.toHaveProperty('capped')
      expect(world.store.settings.appSetting(`auto_compact_at:${s.id}`)).toBeNull()
    })

    it('a point the adapter says that is not under the window is dropped: the window shrank since the process was started', async () => {
      const s = await create()
      handle(s.id).emitContext(10_000, 258_400, undefined, 155_040)
      expect(shown(s.id)).toEqual({ used: 10_000, window: 258_400, exactness: 'exact', compactAt: 155_040 })
      handle(s.id).emitContext(10_000, 258_400, undefined, 300_000)
      expect(shown(s.id)).toEqual({ used: 10_000, window: 258_400, exactness: 'exact' })
    })

    it("Claude with the control turned off after it was on: the reported 1M is the window, and the point goes with the process", async () => {
      const s = await create()
      await restarted(s.id, 10_000, 1_000_000, 'opus-1m')
      handle(s.id).emitContext(304_000, 633_000, 'opus-1m', 600_000, true)
      expect(shown(s.id)).toEqual({ used: 304_000, window: 1_000_000, exactness: 'exact', compactAt: 600_000 })
      await world.rpc('prefs.set', { patch: { autoCompact: { controlled: false } } })
      expect(await world.mgr.processes.sleepSession(s.id)).toBe(true)
      await world.mgr.processes.resumeSession(s.id)
      expect(world.codexAdapter.lastOpts?.autoCompactTokens).toBeUndefined()
      expect(shown(s.id)).toEqual({ used: 304_000, window: 1_000_000, exactness: 'exact' })
      handle(s.id).emitContext(304_000, 1_000_000, 'opus-1m')
      expect(shown(s.id)).toEqual({ used: 304_000, window: 1_000_000, exactness: 'exact' })
    })

    it("Codex reports the model's own window and the point it was started with", async () => {
      const s = await create()
      await restarted(s.id, 10_000, 258_400)
      handle(s.id).emitContext(100_000, 258_400, undefined, 155_040)
      expect(shown(s.id)).toEqual({ used: 100_000, window: 258_400, exactness: 'exact', compactAt: 155_040 })
    })

    it("shows the limit the tool works with while the model's window is not known, and the share of the model's own from then on, whatever the limit (#3194)", async () => {
      const s = await create()
      handle(s.id).emitContext(100_000, 400_000, 'opus', undefined, true)
      expect(shown(s.id)).toEqual({ used: 100_000, window: 400_000, exactness: 'exact' })
      handle(s.id).emitContext(100_000, 1_000_000, 'opus')
      handle(s.id).emitContext(120_000, 400_000, 'opus', undefined, true)
      expect(shown(s.id)).toEqual({ used: 120_000, window: 1_000_000, exactness: 'exact' })
    })
  })

  it("a reading that comes after the model was changed in mid-turn is still the running process's model's, not the chosen one's (#3194)", async () => {
    const s = await create()
    await world.mgr.inputs.send(s.id, 'hello')
    expect(await world.rpc('agents.updateSettings', { sessionId: s.id, model: 'gpt-5.7' })).toMatchObject({ applied: 'after_turn' })
    handle(s.id).emitContext(10_000, 200_000)
    const windowOf = (model: string) => world.mgr.context.modelWindows.of({ tool: 'codex', model, projectId: null })
    expect([windowOf('gpt-5.6'), windowOf('gpt-5.7')]).toEqual([200_000, null])
  })

  it('a new session of a model another session has read the window of gets the value at once', async () => {
    const first = await create()
    handle(first.id).emitContext(10_000, 258_400)
    const second = await create()
    expect(second.id).not.toBe(first.id)
    expect(world.codexAdapter.lastOpts?.autoCompactTokens).toBe(155_040)
  })

  it("follows the setting at the next start: the share changed, then Centralu's control turned off", async () => {
    const s = await create()
    handle(s.id).emitContext(10_000, 200_000)

    await world.rpc('prefs.set', { patch: { autoCompact: { share: 0.5 } } })
    expect(await world.mgr.processes.sleepSession(s.id)).toBe(true)
    await world.mgr.processes.resumeSession(s.id)
    expect(world.codexAdapter.lastOpts?.autoCompactTokens).toBe(100_000)

    await world.rpc('prefs.set', { patch: { autoCompact: { controlled: false } } })
    expect(await world.mgr.processes.sleepSession(s.id)).toBe(true)
    await world.mgr.processes.resumeSession(s.id)
    expect(world.codexAdapter.lastOpts?.autoCompactTokens).toBeUndefined()
    expect(((await world.rpc('prefs.get', {})) as { autoCompact: unknown }).autoCompact).toEqual({ controlled: false, share: 0.5, idleShare: 0.3, nudge: true, nudgeFirst: 0.3, nudgeSecond: null })
  })
})
