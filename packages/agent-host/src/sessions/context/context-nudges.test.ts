import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../../adapters/contract.js'
import { HostSessionManager } from '../../host-session-manager.js'
import { DEFAULT_AUTO_COMPACT, nudgeShares, readAutoCompact } from '@cc/protocol'
import { managerWorld, projectDirs } from '../manager.test-helpers.js'
import { trustedProject } from '../trusted-project.test-helpers.js'
import { ContextNudges, type ContextNudgesHost } from './context-nudges.js'
import { COMPACT_TEXTS } from '../../tools/compact-texts.js'

/**
 * Telling a growing session to compact itself (#1492). The first part reads the rule on a fake host; the second runs it
 * through a real session manager and a fake tool.
 */

const WINDOW = 1_000_000

/** The mechanism tests below read the rule at fixed shares, not at whatever the default is today */
const SHARES = { ...DEFAULT_AUTO_COMPACT, share: 0.6, idleShare: 0.3, nudgeFirst: 0.3 }

function world(over: { window?: number | null; setting?: Partial<typeof DEFAULT_AUTO_COMPACT>; point?: number | null } = {}) {
  const setting = { ...SHARES, ...over.setting }
  const modelWindow = over.window === undefined ? WINDOW : over.window
  // Where the session's running process compacts, as its last reading said: the setting it was started with, by default
  const point = over.point === undefined ? (modelWindow ? Math.round(modelWindow * setting.share) : null) : over.point
  const session = { id: 's1', tool: 'claude', state: 'working', live: true, context: { used: 0, window: WINDOW, exactness: 'exact', ...(point ? { compactAt: point } : {}) } } as SessionInfo
  const told: string[] = []
  const notices: string[] = []
  const state = {
    setting,
    modelWindow,
    tool: true,
    takes: true,
    throws: false,
    /** When set, the tool answers later (Codex's steer): the test settles each note */
    answers: null as null | ((ok: boolean) => void)[],
  }
  const host: ContextNudgesHost = {
    texts: COMPACT_TEXTS,
    session: () => session,
    window: () => state.modelWindow,
    setting: () => state.setting,
    hasCompactTool: () => state.tool,
    nudge: (_id, text) => {
      if (state.throws) throw new Error('closed')
      if (!state.takes) return false
      if (state.answers) {
        return new Promise<boolean>((resolve) =>
          state.answers?.push((ok) => {
            if (ok) told.push(text)
            resolve(ok)
          }),
        )
      }
      told.push(text)
      return true
    },
    notice: (_id, text) => void notices.push(text),
  }
  const n = new ContextNudges(host)
  const emit = (e: NormalizedEvent) => n.observe(e)
  /** One model request of the session's own conversation, as the stream reports it: `size` tokens of input in all */
  const request = (size: number, agent?: string) =>
    emit({
      type: 'usage_update',
      sessionId: 's1',
      tokens: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
      request: { inputTokens: 2_000, cacheReadTokens: size - 12_000, cacheCreationTokens: 10_000, ...(agent ? { agent } : {}) },
    })
  return { n, state, told, notices, emit, request, session }
}

describe('telling a growing session to compact itself (#1492)', () => {
  it('says nothing when the host knows no full window of the model: a share of a floor under it would be told wrong (#1553)', () => {
    const w = world({ window: null })
    w.session.context = { used: 0, window: 633_000, exactness: 'exact', capped: true }
    w.request(400_000)
    expect(w.told).toEqual([])
  })

  it('states the point the running process compacts at, not the setting as it is now (#1553)', () => {
    // Started at 60%, then the share was changed to 40% without a restart: the process still compacts at 600k
    const w = world()
    w.state.setting = { ...w.state.setting, share: 0.4 }
    w.request(310_000)
    w.request(520_000)
    expect(w.told[1]).toMatch(/in the middle of work at 60%/)
    // Nothing is told below a point the process does not have: at 40% by the new setting, the second share would be 30%
    expect(w.told).toHaveLength(2)
  })

  it('tells the first share only, and never states a point, while the process has said none (a restart, or a process Centralu did not start to compact)', () => {
    const w = world({ point: null })
    w.request(310_000)
    w.request(560_000)
    expect(w.told).toHaveLength(1)
    expect(w.told[0]).not.toMatch(/compacts it by itself/)
  })

  it('holds a first share chosen above the share under the second, so it is told before the tool compacts, while the process has said no point', () => {
    // First share 70%, share 60%: the first in force is 45%, 5 points under the second (50%)
    const w = world({ point: null, setting: { nudgeFirst: 0.7 } })
    w.request(440_000)
    expect(w.told).toEqual([])
    w.request(460_000)
    expect(w.told).toHaveLength(1)
    expect(w.told[0]).not.toMatch(/compacts it by itself/)
  })

  it('tells it once past 30% in the middle of a turn, with its size, and again at 10 points below the share the tool compacts at', () => {
    const w = world()
    w.request(250_000)
    expect(w.told).toEqual([])
    w.request(310_000)
    expect(w.told).toHaveLength(1)
    expect(w.told[0]).toMatch(/about 31% full \(310k of 1000k tokens\)/)
    expect(w.told[0]).toMatch(/call sessions\(action="compact", args=\{then: "…"\}\) with then set to what you do next, and end your turn/)
    // Once: more requests under the second share say nothing
    w.request(330_000)
    w.request(480_000)
    expect(w.told).toHaveLength(1)
    // 50% = 60% − 10 points
    w.request(505_000)
    expect(w.told).toHaveLength(2)
    expect(w.told[1]).toMatch(/about 51% full/)
    expect(w.told[1]).toMatch(/compacts it by itself in the middle of work at 60%/)
    expect(w.told[1]).toMatch(/call sessions\(action="compact", args=\{then: "…"\}\) with then set to what you do next, and end your turn/)
    w.request(590_000)
    expect(w.told).toHaveLength(2)
    expect(w.notices).toHaveLength(2)
  })

  it('starts again after a compaction, whoever made it: nothing until 30% is crossed again, then once more', () => {
    const w = world()
    w.request(320_000)
    w.request(520_000)
    expect(w.told).toHaveLength(2)
    w.emit({ type: 'compaction', sessionId: 's1', failed: false, before: 520_000, after: 20_000 })
    w.request(120_000)
    w.request(290_000)
    expect(w.told).toHaveLength(2)
    w.request(315_000)
    expect(w.told).toHaveLength(3)
    w.request(330_000)
    expect(w.told).toHaveLength(3)
    // A fresh conversation (/clear) is a new cycle too
    w.emit({ type: 'conversation_reset', sessionId: 's1' })
    w.request(310_000)
    expect(w.told).toHaveLength(4)
  })

  it('does not start again after a compaction that failed', () => {
    const w = world()
    w.request(320_000)
    w.emit({ type: 'compaction', sessionId: 's1', failed: true, reason: 'Not enough messages to compact.' })
    w.request(330_000)
    expect(w.told).toHaveLength(1)
  })

  it('says it once when one request is over both shares', () => {
    const w = world()
    w.request(560_000)
    expect(w.told).toHaveLength(1)
    expect(w.told[0]).toMatch(/compacts it by itself/)
    w.request(570_000)
    expect(w.told).toHaveLength(1)
  })

  it('never tells a share at or above the share the tool compacts at, and keeps the second below it', () => {
    // The tool compacts at 25%: the second follows it, 10 points below (15%), and the first (30%) is held 5 points under that, at the floor of 10%
    const w = world({ window: 500_000, setting: { share: 0.25 } })
    expect(nudgeShares({ share: 0.25, nudgeFirst: 0.3, nudgeSecond: null })).toEqual({ first: 0.1, second: 0.15 })
    w.request(90_000)
    expect(w.told).toEqual([])
    w.request(105_000)
    expect(w.told).toHaveLength(1)
    // Past the first share too: still the one note, which was the second share's
    w.request(160_000)
    expect(w.told).toHaveLength(1)

    // A second share chosen above the tool's own is held below it
    expect(nudgeShares({ share: 0.5, nudgeFirst: 0.3, nudgeSecond: 0.8 }).second).toBe(0.45)
    expect(nudgeShares({ share: 0.6, nudgeFirst: 0.3, nudgeSecond: null }).second).toBe(0.5)
    expect(nudgeShares({ share: 0.95, nudgeFirst: 0.3, nudgeSecond: null }).second).toBe(0.85)
  })

  it('keeps the first share in force at least 5 points under the second, at every share, chosen or not', () => {
    const points = Array.from({ length: 16 }, (_, i) => Math.round((0.2 + i * 0.05) * 100) / 100)
    for (const share of points) {
      for (const nudgeFirst of [DEFAULT_AUTO_COMPACT.nudgeFirst, 0.1, 0.3, 0.5, 0.9]) {
        for (const nudgeSecond of [null, 0.2, 0.4, 0.6, 0.9]) {
          const read = readAutoCompact({ share, nudgeFirst, nudgeSecond })
          const { first, second } = nudgeShares(read)
          const label = JSON.stringify({ share, nudgeFirst, nudgeSecond })
          // Both under the share the tool compacts at, the first under the second, none under the floor
          expect(second, label).toBeLessThanOrEqual(Math.round((share - 0.05) * 100) / 100)
          expect(first, label).toBeGreaterThanOrEqual(0.1)
          if (second >= 0.15) expect(first, label).toBeLessThanOrEqual(Math.round((second - 0.05) * 100) / 100)
          // A first share that fits is the one chosen; a second chosen under the share is the one in force
          if (nudgeFirst <= second - 0.05) expect(first, label).toBe(nudgeFirst)
          if (nudgeSecond !== null && nudgeSecond <= share - 0.05) expect(second, label).toBe(nudgeSecond)
          // The setting as read says what is in force, so it can be sent back whole
          expect(read.nudgeFirst, label).toBe(first)
          expect(readAutoCompact(read), label).toEqual(read)
        }
      }
    }
  })

  it('follows a chosen first share and second share', () => {
    const w = world({ setting: { nudgeFirst: 0.4, nudgeSecond: 0.55 } })
    w.request(350_000)
    expect(w.told).toEqual([])
    w.request(410_000)
    expect(w.told).toHaveLength(1)
    w.request(530_000)
    expect(w.told).toHaveLength(1)
    w.request(560_000)
    expect(w.told).toHaveLength(2)
  })

  it('says nothing under the compaction floor, with the notices off, with Centralu’s control off, or to a session without the tool', () => {
    // 30% of a 200k window is 60k: a compact would refuse that; the first notice waits for the floor, where it is over both shares
    const small = world({ window: 200_000 })
    small.request(70_000)
    expect(small.told).toEqual([])
    small.request(105_000)
    expect(small.told).toHaveLength(1)

    for (const setting of [{ nudge: false }, { controlled: false }]) {
      const w = world({ setting })
      w.request(400_000)
      expect(w.told).toEqual([])
    }
    const noTool = world()
    noTool.state.tool = false
    noTool.request(400_000)
    expect(noTool.told).toEqual([])

    // The window not known yet (no reading, no model window): the share cannot be told
    const unknown = world({ window: null })
    unknown.session.context = null
    unknown.request(400_000)
    expect(unknown.told).toEqual([])
  })

  it('does not count a subagent’s request: it has a prompt of its own', () => {
    const w = world()
    w.request(400_000, 'toolu_1')
    expect(w.told).toEqual([])
  })

  it('keeps a note the tool does not take now, and tells it with a later request, once', () => {
    const w = world()
    w.state.takes = false
    w.request(320_000)
    expect(w.told).toEqual([])
    expect(w.notices).toEqual([])
    w.state.takes = true
    w.request(325_000)
    expect(w.told).toHaveLength(1)
    expect(w.told[0]).toMatch(/about 33% full/)
    w.request(330_000)
    expect(w.told).toHaveLength(1)
  })

  it('holds a note the tool refuses when it answers later (a steer into a turn that has ended), and tells it with a later request, once (#1504 review)', async () => {
    const w = world()
    w.state.answers = []
    w.request(320_000)
    expect(w.state.answers).toHaveLength(1)
    // More requests while the answer is awaited send nothing more
    w.request(325_000)
    expect(w.state.answers).toHaveLength(1)
    w.state.answers[0]?.(false)
    await Promise.resolve()
    await Promise.resolve()
    // Refused: not told, no notice, the share is still owed
    expect(w.told).toEqual([])
    expect(w.notices).toEqual([])
    // The next turn's first request carries it
    w.request(330_000)
    expect(w.state.answers).toHaveLength(2)
    w.state.answers[1]?.(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(w.told).toHaveLength(1)
    expect(w.told[0]).toMatch(/about 33% full/)
    expect(w.notices).toHaveLength(1)
    w.request(340_000)
    expect(w.state.answers).toHaveLength(2)
  })

  it('does not repeat a note whose send failed with every request', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const w = world()
    w.state.throws = true
    w.request(320_000)
    w.request(325_000)
    w.state.throws = false
    w.request(330_000)
    expect(w.told).toEqual([])
    expect(err).toHaveBeenCalledTimes(1)
    err.mockRestore()
  })

  it('forgets a deleted session, and ignores events after stop()', () => {
    const w = world()
    w.request(320_000)
    w.emit({ type: 'session_deleted', sessionId: 's1' })
    w.request(330_000)
    expect(w.told).toHaveLength(2)
    w.n.stop()
    w.emit({ type: 'compaction', sessionId: 's1', failed: false })
    w.request(530_000)
    expect(w.told).toHaveLength(2)
  })

  /*
   * A host that starts after an update (#1913): the counters are in memory, so the session's stored reading (its size at its last
   * turn's end) is what says which shares the host before told. Woken, it is not told them again
   */
  it('does not tell again a share the stored reading is past when the host starts, and tells the next one once (#1913)', () => {
    const w = world()
    w.session.context = { ...w.session.context!, used: 400_000 }
    w.request(410_000)
    expect(w.told).toEqual([])
    w.request(520_000)
    expect(w.told).toHaveLength(1)
    expect(w.told[0]).toMatch(/in the middle of work at 60%/)
    // A reading taken under this host seeds nothing: its requests were seen here (notices turned on late are told the share)
    const late = world()
    late.state.setting = { ...late.state.setting, nudge: false }
    late.request(400_000)
    late.session.context = { ...late.session.context!, used: 400_000 }
    late.state.setting = { ...late.state.setting, nudge: true }
    late.request(410_000)
    expect(late.told).toHaveLength(1)
  })

  it('tells the first share again after a compaction the starting host hears of: the stored reading is from before it (#1913)', () => {
    const w = world()
    w.session.context = { ...w.session.context!, used: 400_000 }
    w.request(410_000)
    expect(w.told).toEqual([])
    w.emit({ type: 'compaction', sessionId: 's1', failed: false })
    w.request(330_000)
    expect(w.told).toHaveLength(1)
    expect(w.told[0]).toMatch(/about 33% full/)
  })

  it('with no stored reading, tells the first share as before; with one past it, does not (#1913)', () => {
    const none = world()
    none.session.context = null
    none.request(330_000)
    expect(none.told).toHaveLength(1)
    const past = world()
    past.session.context = { ...past.session.context!, used: 330_000 }
    past.request(330_000)
    expect(past.told).toEqual([])
  })
})

describe('on the session manager (#1492)', () => {
  const dir = projectDirs()
  let world: ReturnType<typeof managerWorld>

  beforeEach(() => {
    world = managerWorld()
    // The sizes below are read at fixed shares, as in the fake host above
    world.mgr.prefs.setUiPreferences({ autoCompact: { share: SHARES.share, idleShare: SHARES.idleShare, nudgeFirst: SHARES.nudgeFirst } })
  })
  afterEach(async () => {
    await world.mgr.tenure.disposeAll()
    world.store.close()
  })

  async function session(window = 1_000_000) {
    const { rpc, mgr, adapter } = world
    const p = (await trustedProject(rpc, dir('nudge-'))) as { id: string }
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: dir('nudge-cwd-'), tool: 'claude', permissionPreset: 'ask' })) as { id: string }
    const h = adapter.last!
    await mgr.inputs.send(s.id, 'hello')
    // The reading of the turn before gives the window; the turn then grows past the share on its own
    h.emitContext(20_000, window, undefined, Math.round(window * 0.6))
    h.finishTurn()
    return { id: s.id, h }
  }
  const request = (h: { emitEvent(e: NormalizedEvent): void }, id: string, size: number) =>
    h.emitEvent({
      type: 'usage_update',
      sessionId: id,
      tokens: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
      request: { inputTokens: 1_000, cacheReadTokens: size - 1_000, cacheCreationTokens: 0 },
    })

  it('hands a session past 30% in one turn one quiet note, and a second at 50%, with no turn and no message of its own', async () => {
    const { id, h } = await session()
    h.emitEvent({ type: 'state_change', sessionId: id, state: 'working' })
    request(h, id, 200_000)
    expect(h.nudges).toEqual([])
    world.events.length = 0
    request(h, id, 330_000)
    expect(h.nudges).toHaveLength(1)
    expect(h.nudges[0]).toMatch(/about 33% full/)
    // Quiet: nothing was sent as a message, so no turn starts and none is interrupted; the conversation says what was told
    expect(h.sent).toEqual(['hello'])
    expect(world.events).toContainEqual(expect.objectContaining({ type: 'notice', sessionId: id, from: 'Centralu', label: 'context filling up', audience: 'centralu', text: expect.stringContaining('33% full') }))
    request(h, id, 400_000)
    request(h, id, 520_000)
    expect(h.nudges).toHaveLength(2)
    expect(h.nudges[1]).toMatch(/at 60%/)
    // The agent compacts (any way): the next cycle tells the first share again
    h.emitEvent({ type: 'compaction', sessionId: id, failed: false })
    request(h, id, 330_000)
    expect(h.nudges).toHaveLength(3)
  })

  it('says nothing after a model switch until the new model’s window is read: the old one’s is not its window (#1553)', async () => {
    const { id, h } = await session()
    await world.rpc('agents.updateSettings', { sessionId: id, model: 'sonnet' })
    const now = world.adapter.last!
    now.emitEvent({ type: 'state_change', sessionId: id, state: 'working' })
    request(now, id, 330_000)
    expect(now.nudges).toEqual([])
    expect(h.nudges).toEqual([])
    // Read once, the window is known and the same request is over the first share
    now.emitContext(20_000, 1_000_000, undefined, 600_000)
    request(now, id, 340_000)
    expect(now.nudges).toHaveLength(1)
  })

  it('says nothing with the notices off, and takes the shares from the preferences', async () => {
    const { id, h } = await session()
    world.mgr.prefs.setUiPreferences({ autoCompact: { nudge: false } })
    request(h, id, 400_000)
    expect(h.nudges).toEqual([])
    world.mgr.prefs.setUiPreferences({ autoCompact: { nudge: true, nudgeFirst: 0.5 } })
    request(h, id, 400_000)
    expect(h.nudges).toEqual([])
    request(h, id, 510_000)
    expect(h.nudges).toHaveLength(1)
  })

  it('a host that starts over the same store does not tell a woken session a share it was told by the host before (#1913)', async () => {
    const { id, h } = await session()
    h.emitEvent({ type: 'state_change', sessionId: id, state: 'working' })
    request(h, id, 400_000)
    expect(h.nudges).toHaveLength(1)
    h.emitContext(400_000, 1_000_000, undefined, 600_000)
    h.finishTurn()
    await world.mgr.tenure.disposeAll()
    // The next host reads the session as the last one stored it, and the session is woken
    const next = new HostSessionManager(world.store, new Map<ToolName, AgentAdapter>([['claude', world.adapter]]), () => {})
    try {
      await next.inputs.send(id, 'go on')
      const woken = world.adapter.last!
      expect(woken).not.toBe(h)
      request(woken, id, 410_000)
      expect(woken.nudges).toEqual([])
      woken.emitContext(410_000, 1_000_000, undefined, 600_000)
      request(woken, id, 520_000)
      expect(woken.nudges).toHaveLength(1)
      expect(woken.nudges[0]).toMatch(/at 60%/)
    } finally {
      await next.tenure.disposeAll()
    }
  })

  it('does not tell the second share again after a restart past it, though the woken process says its point only later (#1913)', async () => {
    const { id, h } = await session()
    h.emitEvent({ type: 'state_change', sessionId: id, state: 'working' })
    request(h, id, 550_000)
    expect(h.nudges).toHaveLength(1)
    h.emitContext(550_000, 1_000_000, undefined, 600_000)
    h.finishTurn()
    await world.mgr.tenure.disposeAll()
    const next = new HostSessionManager(world.store, new Map<ToolName, AgentAdapter>([['claude', world.adapter]]), () => {})
    try {
      await next.inputs.send(id, 'go on')
      const woken = world.adapter.last!
      // The stored reading keeps no point; the new process says it with its first reading
      request(woken, id, 560_000)
      woken.emitContext(560_000, 1_000_000, undefined, 600_000)
      request(woken, id, 570_000)
      expect(woken.nudges).toEqual([])
    } finally {
      await next.tenure.disposeAll()
    }
  })
})
