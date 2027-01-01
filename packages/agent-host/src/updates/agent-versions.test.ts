import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionLiveDefaults, type AgentVersions, type SessionInfo } from '@cc/protocol'
import { AgentVersionService, type VersionSessions } from './agent-versions.js'
import { restartDecision } from './restart-decision.js'
import type { SessionIdle } from '../idle.js'

const IDLE: SessionIdle = { idle: true }

describe('whether to restart a session on the installed CLI (#297)', () => {
  const base = { session: { live: true, agentVersion: '2.1.282' }, installed: '2.1.290', idle: IDLE, queued: false, quietFor: 60_000, quietMs: 60_000 }

  it('restarts a live, idle, quiet session that runs an older CLI', () => {
    expect(restartDecision(base)).toEqual({ restart: true })
  })

  it('leaves a session alone while it holds anything the restart would lose', () => {
    for (const reason of ['turn', 'approval', 'question', 'background'] as const) {
      expect(restartDecision({ ...base, idle: { idle: false, reason } })).toEqual({ restart: false, why: reason })
    }
  })

  it('leaves a session alone while an input is queued for it', () => {
    expect(restartDecision({ ...base, queued: true })).toEqual({ restart: false, why: 'queued' })
  })

  it('waits out the quiet period after the session last said anything', () => {
    expect(restartDecision({ ...base, quietFor: 59_999 })).toEqual({ restart: false, why: 'recent' })
  })

  it('does not restart a session already on the installed version, one whose version is unknown, or one with no process', () => {
    expect(restartDecision({ ...base, installed: '2.1.282' })).toEqual({ restart: false, why: 'current' })
    expect(restartDecision({ ...base, session: { live: true, agentVersion: null } })).toEqual({ restart: false, why: 'current' })
    expect(restartDecision({ ...base, installed: null })).toEqual({ restart: false, why: 'current' })
    expect(restartDecision({ ...base, session: { live: false, agentVersion: '2.1.282' } })).toEqual({ restart: false, why: 'not_live' })
  })
})

function session(id: string, over: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id, projectId: 'p1', kind: 'worker', tool: 'claude', externalId: 'ext', name: id, autoNamed: false, state: 'waiting_input',
    lastSeq: 0, createdAt: 0, waitingSince: null, live: true, model: null, effort: null, verbosity: null,
    serviceTier: null, importedFrom: null, worktree: null, scopeSessionIds: null, roleAppend: null,
    appId: null, parentSessionId: null, ...sessionLiveDefaults(), agentVersion: '2.1.282', ...over,
  }
}

class FakeSessions implements VersionSessions {
  sessions = new Map<string, SessionInfo>()
  idle = new Map<string, SessionIdle>()
  restarted: string[] = []
  moved: [string, string, string][] = []
  listSessions() {
    return [...this.sessions.values()]
  }
  sessionIdle(id: string) {
    return this.idle.get(id) ?? IDLE
  }
  inputQueued() {
    return false
  }
  async restartSession(id: string) {
    this.restarted.push(id)
    const s = this.sessions.get(id)!
    s.agentVersion = '2.1.290'
    return { resumed: true }
  }
  noteAgentMoved(id: string, from: string, to: string) {
    this.moved.push([id, from, to])
  }
  failed: [string, string, string][] = []
  noteAgentMoveFailed(id: string, to: string, why: string) {
    this.failed.push([id, to, why])
  }
}

describe('the agent version service (#297)', () => {
  let now = 1_000_000
  let installed: string | null = '2.1.290'
  let sessions: FakeSessions
  let published: AgentVersions[]
  let autoApply = true
  const turn = (svc: AgentVersionService, on: boolean) => {
    autoApply = on
    svc.observe({ type: 'prefs_changed' })
  }

  const make = () =>
    new AgentVersionService({
      tools: () => [{ tool: 'claude', installedVersion: async () => installed }],
      sessions,
      processes: sessions,
      notes: sessions,
      publish: (s) => published.push(s),
      readAutoApply: () => autoApply,
      now: () => now,
      quietMs: 60_000,
    })

  beforeEach(() => {
    vi.useFakeTimers()
    now = 1_000_000
    installed = '2.1.290'
    autoApply = true
    sessions = new FakeSessions()
    published = []
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const advance = async (ms: number) => {
    now += ms
    await vi.advanceTimersByTimeAsync(ms)
  }

  it('reads the installed versions and publishes them, with moving idle sessions on by default', async () => {
    const svc = make()
    const s = await svc.check(true)
    expect(s).toEqual({ installed: { claude: '2.1.290' }, autoApply: true, checkedAt: now, notUpdated: {} })
    expect(published.at(-1)).toEqual(s)
    expect(svc.installedNow('claude')).toBe('2.1.290')
  })

  it('restarts an idle session on the new CLI by itself once it has been quiet, and says so in the conversation', async () => {
    sessions.sessions.set('a', session('a'))
    const svc = make()
    svc.observe({ type: 'turn_complete', sessionId: 'a' })
    await svc.check(true)
    await advance(59_000)
    expect(sessions.restarted).toEqual([])
    await advance(1_000)
    expect(sessions.restarted).toEqual(['a'])
    expect(sessions.moved).toEqual([['a', '2.1.282', '2.1.290']])
  })

  it('says once in the conversation when a move did not happen, and why', async () => {
    sessions.sessions.set('a', session('a'))
    sessions.restartSession = async (id: string) => {
      sessions.restarted.push(id)
      return { resumed: false, reason: 'the conversation file is locked' }
    }
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const svc = make()
      svc.observe({ type: 'turn_complete', sessionId: 'a' })
      await svc.check(true)
      await advance(60_000)
      expect(sessions.failed).toEqual([['a', '2.1.290', 'the conversation file is locked']])
      svc.observe({ type: 'turn_complete', sessionId: 'a' })
      await advance(60_000)
      expect(sessions.restarted).toEqual(['a'])
      expect(sessions.failed).toHaveLength(1)
    } finally {
      quiet.mockRestore()
    }
  })

  describe('a CLI whose process reports an older version than --version (#3556)', () => {
    const STILL = ['a', '2.1.290', 'its new process still reports 2.1.282']
    let svc: AgentVersionService
    const report = (version: string) => {
      sessions.sessions.get('a')!.agentVersion = version
      svc.observe({ type: 'agent_version', sessionId: 'a', version })
    }
    const turnEnds = async () => {
      svc.observe({ type: 'turn_complete', sessionId: 'a' })
      await advance(120_000)
    }
    const restartReports = (whileStarting: string) => {
      sessions.restartSession = async (id: string) => {
        sessions.restarted.push(id)
        report(whileStarting)
        return { resumed: true }
      }
    }

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      sessions.sessions.set('a', session('a'))
      svc = make()
    })
    afterEach(() => vi.restoreAllMocks())

    it('is restarted once, told once that it did not move, and moved again only to a newer version', async () => {
      restartReports('2.1.282')
      await svc.check(true)
      await advance(600_000)
      await turnEnds()
      await svc.check(true)
      await turnEnds()
      expect(sessions.restarted).toEqual(['a'])
      expect(sessions.moved).toEqual([])
      expect(sessions.failed).toEqual([STILL])
      installed = '2.1.291'
      restartReports('2.1.291')
      await svc.check(true)
      await advance(60_000)
      expect(sessions.restarted).toEqual(['a', 'a'])
      expect(sessions.moved).toEqual([['a', '2.1.282', '2.1.291']])
    })

    it('is moved once to what it brought when it updated itself, is judged the same when it reports only with its first turn, and told once however often it wakes', async () => {
      installed = '2.1.282'
      await svc.check(true)
      report('2.1.282')
      installed = '2.1.290'
      await svc.check(true)
      await turnEnds()
      expect(sessions.failed).toEqual([])
      expect(sessions.moved).toEqual([['a', '2.1.282', '2.1.290']])
      for (let wake = 0; wake < 3; wake++) {
        report('2.1.290')
        report('2.1.282')
        await turnEnds()
      }
      expect(sessions.restarted).toEqual(['a'])
      expect(sessions.failed).toEqual([STILL])
    })

    it('is still restarted when the person asks, who is told again if it did not move, and it moves once it can', async () => {
      restartReports('2.1.282')
      await svc.check(true)
      await advance(60_000)
      expect(await svc.applyNow()).toEqual({ restarted: [], busy: ['a'] })
      expect(sessions.restarted).toEqual(['a', 'a'])
      expect(sessions.failed).toEqual([STILL, STILL])
      restartReports('2.1.290')
      expect(await svc.applyNow()).toEqual({ restarted: ['a'], busy: [] })
      expect(sessions.moved).toEqual([['a', '2.1.282', '2.1.290']])

      sessions.sessions.get('a')!.tool = 'codex'
      report('0.177.0')
      await svc.check(true)
      sessions.sessions.get('a')!.tool = 'claude'
      installed = '2.1.282'
      await svc.check(true)
      report('2.1.282')
      expect(sessions.failed).toHaveLength(2)
      installed = '2.1.290'
      await svc.check(true)
      await turnEnds()
      expect(sessions.moved).toHaveLength(2)
    })

    it('is told once when its conversation is not taken up either', async () => {
      await svc.check(true)
      sessions.restartSession = async (id: string) => {
        sessions.restarted.push(id)
        report('2.1.282')
        return { resumed: false, reason: 'the conversation file is locked' } as never
      }
      expect(await svc.applyNow()).toEqual({ restarted: [], busy: ['a'] })
      expect(sessions.failed).toEqual([STILL])
    })
  })

  it('never restarts a session that is working, waiting on the person or running background work', async () => {
    sessions.sessions.set('a', session('a'))
    sessions.idle.set('a', { idle: false, reason: 'background' })
    const svc = make()
    await svc.check(true)
    await advance(120_000)
    expect(sessions.restarted).toEqual([])
    sessions.idle.set('a', IDLE)
    svc.observe({ type: 'background_tasks', sessionId: 'a', live: [] })
    await advance(60_000)
    expect(sessions.restarted).toEqual(['a'])
  })

  it('an event from the session pushes the restart back: a person typing the next message is not cut off', async () => {
    sessions.sessions.set('a', session('a'))
    const svc = make()
    await svc.check(true)
    await advance(50_000)
    svc.observe({ type: 'user_message', sessionId: 'a', seq: 2, text: 'next' })
    await advance(50_000)
    expect(sessions.restarted).toEqual([])
    await advance(10_000)
    expect(sessions.restarted).toEqual(['a'])
  })

  it('with the setting off, nothing restarts by itself, but the header’s action still restarts the idle ones', async () => {
    autoApply = false
    sessions.sessions.set('a', session('a'))
    sessions.sessions.set('b', session('b'))
    sessions.idle.set('b', { idle: false, reason: 'turn' })
    sessions.sessions.set('c', session('c', { agentVersion: '2.1.290' }))
    const svc = make()
    await svc.check(true)
    await advance(300_000)
    expect(sessions.restarted).toEqual([])
    expect(await svc.applyNow()).toEqual({ restarted: ['a'], busy: ['b'] })
    expect(sessions.restarted).toEqual(['a'])
  })

  it('the header’s action waits for no quiet period, but an agent’s (keepQuiet) leaves a session that spoke within the last minute', async () => {
    autoApply = false
    sessions.sessions.set('a', session('a'))
    const svc = make()
    await svc.check(true)
    await advance(300_000)
    svc.observe({ type: 'user_message', sessionId: 'a', seq: 2, text: 'next' })
    await advance(10_000)
    expect(await svc.applyNow({ keepQuiet: true })).toEqual({ restarted: [], busy: ['a'] })
    expect(sessions.restarted).toEqual([])
    expect(await svc.applyNow()).toEqual({ restarted: ['a'], busy: [] })
  })

  it('an agent’s apply restarts a session once it has been quiet for the whole minute', async () => {
    autoApply = false
    sessions.sessions.set('a', session('a'))
    const svc = make()
    await svc.check(true)
    svc.observe({ type: 'user_message', sessionId: 'a', seq: 2, text: 'next' })
    await advance(59_000)
    expect(await svc.applyNow({ keepQuiet: true })).toEqual({ restarted: [], busy: ['a'] })
    await advance(1_000)
    expect(await svc.applyNow({ keepQuiet: true })).toEqual({ restarted: ['a'], busy: [] })
  })

  it('turning the setting off stops a restart that was already scheduled', async () => {
    sessions.sessions.set('a', session('a'))
    const svc = make()
    await svc.check(true)
    turn(svc, false)
    expect(svc.current().autoApply).toBe(false)
    await advance(120_000)
    expect(sessions.restarted).toEqual([])
  })

  describe('updating the CLIs themselves (#2985)', () => {
    const HOURS_6 = 6 * 60 * 60 * 1000
    let updates: string[]
    let answer: Record<string, () => Promise<string | null>>
    const updating = (updateEnded = async (_tool: string) => false) =>
      new AgentVersionService({
        tools: () => [
          ...['claude', 'codex'].map((tool) => ({ tool, installedVersion: async () => installed, update: () => (updates.push(tool), answer[tool]!()) })),
          { tool: 'grok', installedVersion: async () => null },
        ],
        sessions, processes: sessions, notes: sessions, updateEnded,
        publish: (s) => published.push(s),
        readAutoApply: () => autoApply,
          now: () => now,
        quietMs: 60_000,
      })

    beforeEach(() => {
      updates = []
      answer = { claude: async () => null, codex: async () => null }
      vi.spyOn(console, 'error').mockImplementation(() => {})
    })
    afterEach(() => vi.restoreAllMocks())

    it('runs one after the other at the start and every six hours, and an idle session moves to what it brought', async () => {
      installed = '2.1.282'
      sessions.sessions.set('a', session('a'))
      let done = () => {}
      answer.claude = () =>
        new Promise((resolve) => {
          done = () => {
            installed = '2.1.290'
            resolve(null)
          }
        })
      const svc = updating()
      svc.start()
      await advance(0)
      expect(updates).toEqual(['claude'])
      done()
      await advance(0)
      expect(updates).toEqual(['claude', 'codex'])
      expect(svc.current().installed.claude).toBe('2.1.290')
      await advance(60_000)
      expect(sessions.moved).toEqual([['a', '2.1.282', '2.1.290']])
      answer.claude = async () => null
      await advance(HOURS_6 - 60_001)
      expect(updates).toHaveLength(2)
      await advance(1)
      expect(updates).toEqual(['claude', 'codex', 'claude', 'codex'])
      svc.stop()
    })

    it('has a start wait for the update of its CLI, also one an earlier host began, and then know the new version', async () => {
      autoApply = false
      installed = '2.1.282'
      let end = (_ran: boolean) => {}
      const svc = updating((tool) => (tool === 'claude' ? new Promise((resolve) => (end = resolve)) : Promise.resolve(false)))
      await svc.check(true)
      let ready = false
      const start = svc.readyToStart('claude').then(() => (ready = true))
      await svc.readyToStart('codex')
      installed = '2.1.290'
      await advance(1_000)
      expect(ready).toBe(false)
      end(true)
      await start
      expect(svc.installedNow('claude')).toBe('2.1.290')
    })

    it('has a start wait for its own update until the version is read again, and not for the update of another CLI', async () => {
      installed = '2.1.282'
      let end = () => {}
      answer.claude = () => new Promise((resolve) => (end = () => resolve(null)))
      const svc = updating()
      svc.start()
      await advance(0)
      await svc.readyToStart('codex')
      let ready = false
      const start = svc.readyToStart('claude').then(() => (ready = true))
      installed = '2.1.290'
      await advance(60_000)
      expect(ready).toBe(false)
      end()
      await start
      expect(svc.installedNow('claude')).toBe('2.1.290')
      svc.stop()
    })

    it('lets a start go on after two minutes of an update that hangs', async () => {
      const hangs = () => new Promise<never>(() => {})
      answer.claude = hangs
      const svc = updating((tool) => (tool === 'codex' ? hangs() : Promise.resolve(false)))
      svc.start()
      await advance(0)
      const ready: string[] = []
      for (const tool of ['claude', 'codex']) void svc.readyToStart(tool).then(() => ready.push(tool))
      await advance(119_999)
      expect(ready).toEqual([])
      await advance(1)
      expect(ready).toEqual(['claude', 'codex'])
      await svc.readyToStart('claude')
      await svc.readyToStart('codex')
      svc.stop()
    })

    it('goes on to the next CLI after an hour of an update that hangs, says so, and has starts wait again for a later one', async () => {
      answer.claude = () => new Promise<never>(() => {})
      const svc = updating()
      svc.start()
      await advance(0)
      const waited = svc.readyToStart('claude')
      await advance(120_000)
      await waited
      await advance(60 * 60_000 - 120_001)
      expect(updates).toEqual(['claude'])
      await advance(1)
      expect(updates).toEqual(['claude', 'codex'])
      expect(published.at(-1)?.notUpdated).toEqual({ claude: 'its update was still running after an hour' })
      await advance(HOURS_6 - 60 * 60_000)
      let ready = false
      void svc.readyToStart('claude').then(() => (ready = true))
      await advance(119_999)
      expect(ready).toBe(false)
      svc.stop()
    })

    it('starts all the same when the mark of a running update cannot be read', async () => {
      await updating(() => Promise.reject(new Error('EACCES'))).readyToStart('claude')
    })

    it('says why a CLI was not updated until its next update works, and still updates the next one', async () => {
      answer.claude = async () => 'No permission to install the update'
      answer.codex = async () => Promise.reject(new Error('the terminal service ended (1)'))
      const svc = updating()
      svc.start()
      await advance(0)
      expect(published.at(-1)?.notUpdated).toEqual({ claude: 'No permission to install the update', codex: 'the terminal service ended (1)' })
      answer.claude = async () => null
      await advance(HOURS_6)
      expect(published.at(-1)?.notUpdated).toEqual({ codex: 'the terminal service ended (1)' })
      turn(svc, false)
      expect(published.at(-1)?.notUpdated).toEqual({})
      svc.stop()
    })

    it('drops the reason once somebody else brought another version, not while the CLI is gone, and keeps the one of an update that lost it for a moment', async () => {
      let fail = () => {}
      answer.claude = () => new Promise((resolve) => (fail = () => resolve('Upgrade failed')))
      const svc = updating()
      svc.start()
      await advance(0)
      const read = async (version: string | null) => {
        installed = version
        await svc.check(true)
        return svc.current().notUpdated
      }
      await read(null)
      installed = '2.1.290'
      fail()
      await advance(0)
      expect(published.at(-1)?.notUpdated).toEqual({ claude: 'Upgrade failed' })
      expect(await read('2.1.290')).toEqual({ claude: 'Upgrade failed' })
      expect(await read(null)).toEqual({ claude: 'Upgrade failed' })
      expect(await read('2.1.291')).toEqual({})
      expect(published.at(-1)?.notUpdated).toEqual({})
      svc.stop()
    })

    it('hands on the reason and the version read after a failure, not after success, a switch turned off meanwhile or a host that stops', async () => {
      const failed = vi.fn(async (_why: string, _installed: string | null) => Promise.reject(new Error('mail store closed')))
      const svcOf = (update: () => Promise<string | null>) =>
        new AgentVersionService({
          tools: () => [{ tool: 'claude', installedVersion: async () => installed, update, failed }],
          sessions, processes: sessions, notes: sessions, publish: () => {}, readAutoApply: () => autoApply, now: () => now,
        })
      const run = async (why: string | null, meanwhile: (svc: AgentVersionService) => void = () => {}) => {
        autoApply = true
        const svc: AgentVersionService = svcOf(async () => (meanwhile(svc), why))
        svc.start()
        await advance(0)
        svc.stop()
      }
      await run(null)
      await run('Upgrade failed', (svc) => turn(svc, false))
      await run('Upgrade failed', (svc) => svc.stop())
      expect(failed).not.toHaveBeenCalled()
      await run('Upgrade failed', () => void (installed = null))
      expect(failed.mock.calls).toEqual([['Upgrade failed', null]])
    })

    it('updates nothing with the switch off, and starts at once when it is turned on', async () => {
      autoApply = false
      const svc = updating()
      svc.start()
      await advance(HOURS_6)
      expect(updates).toEqual([])
      turn(svc, true)
      await advance(0)
      expect(updates).toEqual(['claude', 'codex'])
      svc.stop()
    })

    it.each([
      ['the host stops', (svc: AgentVersionService) => svc.stop()],
      ['the switch goes off', (svc: AgentVersionService) => turn(svc, false)],
    ])('starts no further update once %s, and lets the running one end', async (_, act) => {
      let done = (_why: string | null) => {}
      answer.claude = () => new Promise((resolve) => (done = resolve))
      const svc = updating()
      svc.start()
      await advance(0)
      act(svc)
      done(null)
      await advance(HOURS_6)
      expect(updates).toEqual(['claude'])
    })
  })

  it('reads no version by a clock of its own, with a session live or not (#2907)', async () => {
    sessions.sessions.set('a', session('a', { agentVersion: '2.1.290' }))
    const svc = make()
    svc.start()
    await advance(60 * 60_000)
    expect(published).toHaveLength(1)
    svc.stop()
  })

  it('a focus soon after a reading answers with it; a process reporting a newer CLI than the reading reads again', async () => {
    installed = '2.1.282'
    sessions.sessions.set('a', session('a'))
    const svc = make()
    await svc.check(true)
    installed = '2.1.290'
    expect((await svc.check(false)).installed.claude).toBe('2.1.282')
    svc.observe({ type: 'agent_version', sessionId: 'a', version: '2.1.290' })
    await vi.advanceTimersByTimeAsync(0)
    expect(svc.current().installed.claude).toBe('2.1.290')
  })

  it('a process that names its version has a CLI read again whose version could not be read (#2792)', async () => {
    installed = null
    sessions.sessions.set('a', session('a'))
    const svc = make()
    expect((await svc.check(true)).installed.claude).toBeNull()
    installed = '2.1.290'
    svc.observe({ type: 'agent_version', sessionId: 'a', version: '2.1.290' })
    await vi.advanceTimersByTimeAsync(0)
    expect(svc.current().installed.claude).toBe('2.1.290')
  })
})
