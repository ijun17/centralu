import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Interruption } from '@cc/protocol'
import { PERSON } from '../kernel/address.js'
import { Starred } from '../kernel/rpc-error.js'
import { DAY_MS, HOUR_MS, MINUTE_MS } from '../kernel/time-constants.js'
import { NOW, at, hostWorld } from './host-mail.test-helpers.js'
import { momentOf, momentText } from './schedule-times.js'

const worlds: ReturnType<typeof hostWorld>[] = []
afterEach(() => {
  for (const w of worlds.splice(0)) w.stop()
  vi.unstubAllEnvs()
})

const START = '2027-01-04 08:00'
type Opts = NonNullable<Parameters<typeof hostWorld>[0]>

function open(opts: Opts = {}, zone = 'Asia/Seoul') {
  vi.stubEnv('TZ', zone)
  const w = hostWorld({ clock: { t: momentOf(START, NOW) ?? NaN }, ...opts })
  worlds.push(w)
  w.afterReady()
  const box = w.store.mailbox.messages
  const sent = (to: string, from = PERSON) => box.feedOf(to, { limit: 100 }).filter((m) => m.sender === from)
  const only = () => w.schedules.list()[0]!
  const answer = (id: string) => {
    const open = sent(at(id)).filter((m) => box.recipient(m.id, at(id))?.settled === null)
    for (const m of open) w.mail.reply(at(id), { mailId: m.id, kind: 'answer', text: 'done' })
  }
  return { ...w, sent, only, answer, daily: (to: { sessionId?: string; projectId?: string } = { sessionId: 'b' }) => w.schedules.save({ text: 'Check the build', every: '0 9 * * *', ...to }, undefined) }
}

const results = (w: ReturnType<typeof open>) => w.only().runs.map((r) => r.result)
const limit = (over: Partial<Interruption> = {}): Interruption => ({ reason: 'limit', at: 0, autoContinue: { tries: 1, at: 1 }, ...over })

function starting() {
  const calls: string[] = []
  const world: { table: ReturnType<typeof hostWorld>['table'] } = { table: {} }
  let n = 0
  const make = () => {
    const id = `n${++n}`
    world.table[id] = { name: id, projectId: 'p1' }
    return id
  }
  const archived: string[] = []
  const behaviour: { starred?: boolean; fails?: string } = {}
  const schedules: NonNullable<Opts['schedules']> = {
    startAs: async (caller, asked) => {
      calls.push(`start as ${caller}${asked.project ? ` in ${asked.project}` : ''}: ${asked.task}`)
      if (behaviour.fails) return { state: 'refused', text: behaviour.fails }
      return { state: 'started', session: { id: make(), name: 'x' }, taskMail: null, project: null, machine: null, worktree: false } as never
    },
    startForPerson: async (projectId, task) => {
      calls.push(`start in ${projectId}: ${task}`)
      return behaviour.fails ? { error: behaviour.fails } : { child: { id: make() } }
    },
    archiveIfAtRest: async (id) => {
      calls.push(`archive ${id}`)
      if (behaviour.starred) throw new Starred()
      archived.push(id)
    },
    callApp: async () => '',
  }
  const run = (opts: Opts = {}) => {
    const w = open({ schedules, ...opts })
    world.table = w.table
    return w
  }
  return { calls, behaviour, archived, schedules, run }
}

describe('a schedule to a session', () => {
  it("sends the person's ask at its time and again the next day", async () => {
    const w = open()
    expect(w.daily()).toMatchObject({ words: 'Every day at 09:00', zone: 'Asia/Seoul', to: { kind: 'session', sessionId: 'b', name: 'beta' }, by: { kind: 'person' }, can: ['run', 'pause', 'edit', 'delete'] })
    await w.advance(59 * MINUTE_MS)
    expect(w.sent(at('b'))).toEqual([])
    await w.advance(MINUTE_MS)
    expect(w.sent(at('b'))).toMatchObject([{ body: 'Check the build', needsReply: true }])
    expect(momentText(w.only().next!)).toBe('2027-01-05 09:00')
    w.answer('b')
    await w.advance(DAY_MS)
    expect(w.sent(at('b'))).toHaveLength(2)
    expect(w.only().runs).toMatchObject([{ result: 'sent', sessionId: 'b' }, { result: 'sent', mailId: w.sent(at('b'))[1]!.id }])
  })

  it('makes up three missed days with one run', async () => {
    const w = open()
    w.daily()
    w.clock.t += 3 * DAY_MS + 2 * HOUR_MS
    await w.advance(MINUTE_MS)
    await w.advance(HOUR_MS)
    expect(w.sent(at('b'))).toHaveLength(1)
    expect(momentText(w.only().next!)).toBe('2027-01-08 09:00')
  })

  it('goes by the clock of the zone the computer is in now', async () => {
    const w = open()
    w.daily()
    await w.advance(HOUR_MS)
    w.answer('b')
    vi.stubEnv('TZ', 'Europe/Berlin')
    expect(w.only()).toMatchObject({ zone: 'Europe/Berlin' })
    await w.advance(8 * HOUR_MS - MINUTE_MS)
    expect(w.sent(at('b'))).toHaveLength(1)
    await w.advance(MINUTE_MS)
    expect(w.sent(at('b'))).toHaveLength(2)
  })

  it('runs once when two sweeps meet', async () => {
    const w = open({ signIns: { signedOut: async () => null } })
    w.hooks.mail!.schedules.add('a', { to: { sessionId: 'b' }, text: 'Look', needsReply: false, every: '0 9 * * *' })
    w.clock.t += HOUR_MS
    w.schedules.sweep()
    w.schedules.sweep()
    await w.advance(0)
    expect(w.sent(at('b'), at('a'))).toHaveLength(1)
    expect(results(w)).toEqual(['sent'])
  })

  it('writes the mail and the run together: a host that ends between them leaves neither, and the next one runs it once', async () => {
    const w = open()
    w.daily()
    w.clock.t += HOUR_MS
    const write = vi.spyOn(w.store.settings, 'setAppSetting').mockImplementation(() => {
      throw new Error('the host ended')
    })
    w.schedules.sweep()
    await w.advance(0)
    expect(w.sent(at('b'))).toEqual([])
    write.mockRestore()
    w.stop()
    const next = open({ store: w.store, clock: w.clock })
    await next.advance(MINUTE_MS)
    expect(next.sent(at('b'))).toHaveLength(1)
    expect(results(next)).toEqual(['sent'])
  })

  it('sends a one-time schedule once and is gone then, at a limit too', async () => {
    const w = open()
    w.more.set('b', { interruption: limit() })
    w.schedules.save({ text: 'Once', sessionId: 'b', at: '2027-01-04 09:30' }, undefined)
    expect(w.only()).toMatchObject({ at: '2027-01-04 09:30', words: 'Once' })
    await w.advance(90 * MINUTE_MS)
    expect(w.sent(at('b'))).toHaveLength(1)
    expect(w.schedules.list()).toEqual([])
  })

  it('tells its maker of a failed run once, until a run works again', async () => {
    const w = open({ signIns: { signedOut: async (id) => (id === 'b' && signedOut ? 'Codex' : null) } })
    let signedOut = true
    w.hooks.mail!.schedules.add('a', { to: { sessionId: 'b' }, text: 'Look', needsReply: true, every: '0 * * * *' })
    const told = () => w.sent(at('a'), 'centralu').filter((m) => m.body.includes('schedule-failed'))
    await w.advance(3 * HOUR_MS)
    expect(told()).toHaveLength(1)
    expect(told()[0]!.body).toContain('schedule-failed Look: ')
    expect(results(w)).toEqual(['failed'])
    signedOut = false
    await w.advance(HOUR_MS)
    for (const m of w.sent(at('b'), at('a'))) w.mail.reply(at('b'), { mailId: m.id, kind: 'answer', text: 'ok' })
    signedOut = true
    await w.advance(HOUR_MS)
    expect(told()).toHaveLength(2)
    expect(results(w)).toEqual(['failed', 'sent', 'failed'])
  })

  it('keeps a schedule of a later build that it cannot read, and does not run it', async () => {
    const w = open()
    w.daily()
    const later = { id: 's_later', text: 'x', to: { app: 'board', tool: 'sync' }, by: PERSON, needsReply: false, every: '* * * * *', since: 0, runs: [] }
    w.store.settings.setAppSetting('schedules', JSON.stringify([later, ...JSON.parse(w.store.settings.appSetting('schedules')!) as object[]]))
    await w.advance(2 * HOUR_MS)
    expect(w.schedules.list()).toHaveLength(1)
    expect(JSON.parse(w.store.settings.appSetting('schedules')!)).toContainEqual(later)
  })
})

describe('a repeat whose run before is not finished', () => {
  const second = async (before: (w: ReturnType<typeof open>) => void, after: (w: ReturnType<typeof open>) => void = () => {}) => {
    const w = open()
    before(w)
    w.daily()
    await w.advance(HOUR_MS)
    after(w)
    await w.advance(DAY_MS)
    return w
  }

  it('is skipped while its ask waits, and goes on once it is answered', async () => {
    const w = open()
    w.daily()
    await w.advance(HOUR_MS)
    const ask = w.sent(at('b'))[0]!
    w.mail.reply(at('b'), { mailId: ask.id, kind: 'ask', text: 'Which one?' })
    await w.advance(2 * DAY_MS)
    expect(w.sent(at('b'))).toHaveLength(1)
    expect(results(w)).toEqual(['skipped', 'sent'])
    w.mail.reply(at('b'), { mailId: ask.id, kind: 'answer', text: 'done' })
    await w.advance(DAY_MS)
    expect(results(w)).toEqual(['sent', 'skipped', 'sent'])
  })

  it('is skipped while its mail is unread', async () => {
    const w = await second((x) => x.states.set('b', { kind: 'busy', why: 'turn' }))
    expect(results(w)).toEqual(['skipped', 'sent'])
  })

  it('is skipped while Centralu goes on with it after a limit, and runs when that turn is over', async () => {
    const w = await second(() => {}, (x) => {
      x.hooks.stopped?.('b', 'limit')
      x.more.set('b', { interruption: limit() })
    })
    expect(results(w)).toEqual(['skipped', 'sent'])
    w.more.delete('b')
    w.states.set('b', { kind: 'busy', why: 'turn' })
    await w.advance(DAY_MS)
    expect(results(w)).toEqual(['skipped', 'sent'])
    w.states.delete('b')
    await w.advance(DAY_MS)
    expect(results(w)).toEqual(['sent', 'skipped', 'sent'])
  })

  it.each([
    ['its reset is not known', limit({ autoContinue: { tries: 1 } })],
    ['continuing is switched off', limit({ autoContinue: undefined as never })],
  ])('runs at a limit when %s', async (_why, interruption) => {
    const w = await second(() => {}, (x) => {
      x.hooks.stopped?.('b', 'limit')
      x.more.set('b', { interruption })
    })
    expect(results(w)).toEqual(['sent', 'sent'])
  })

  it('runs though the session works on something else, when its ask is answered', async () => {
    const w = await second(() => {}, (x) => {
      x.answer('b')
      x.states.set('b', { kind: 'busy', why: 'turn' })
    })
    expect(results(w)).toEqual(['sent', 'sent'])
  })

  it('runs when the person stopped the run before', async () => {
    const w = await second(() => {}, (x) => x.hooks.stopped?.('b', 'stopped'))
    expect(results(w)).toEqual(['sent', 'sent'])
  })
})

describe('a schedule to a new session', () => {
  it("starts one in the project, sends the person's ask, and archives the one before as the next begins", async () => {
    const s = starting()
    const w = s.run()
    w.daily({ projectId: 'p1' })
    await w.advance(HOUR_MS)
    expect(s.calls).toEqual(['start in p1: Check the build'])
    expect(w.only().runs).toMatchObject([{ result: 'sent', sessionId: 'n1', mailId: w.sent(at('n1'))[0]!.id }])
    w.answer('n1')
    await w.advance(DAY_MS)
    expect(s.calls.slice(1)).toEqual(['archive n1', 'start in p1: Check the build'])
    expect(w.sent(at('n2'))).toMatchObject([{ needsReply: true }])
  })

  it('leaves the one before when it is starred, or when the person took part in it', async () => {
    const s = starting()
    const w = s.run()
    s.behaviour.starred = true
    w.daily({ projectId: 'p1' })
    await w.advance(HOUR_MS)
    w.answer('n1')
    await w.advance(DAY_MS)
    expect(s.archived).toEqual([])
    expect(s.calls.filter((c) => c.startsWith('start'))).toHaveLength(2)
    w.answer('n2')
    vi.spyOn(w.store.messages, 'personWroteSince').mockImplementation((id, _, as) => id === 'n2' && as === 'taking part')
    await w.advance(DAY_MS)
    expect(s.calls).not.toContain('archive n2')
    expect(s.calls.filter((c) => c.startsWith('start'))).toHaveLength(3)
  })

  it('is started at most once when the host ends while it starts', async () => {
    const s = starting()
    const w = s.run({ schedules: { ...s.schedules, startForPerson: () => new Promise(() => {}) } })
    w.daily({ projectId: 'p1' })
    await w.advance(HOUR_MS)
    w.stop()
    const next = s.run({ store: w.store, clock: w.clock })
    await next.advance(HOUR_MS)
    expect(s.calls).toEqual([])
    expect(momentText(next.only().next!)).toBe('2027-01-05 09:00')
  })

  it('starts as the agent that made it, in the project it named', async () => {
    const s = starting()
    const w = s.run()
    const { agents } = w.schedules
    agents.add('a', { to: { project: null }, text: 'Sweep', needsReply: true, every: '0 9 * * *' })
    agents.add('orc', { to: { project: 'p2' }, text: 'Sort', needsReply: true, at: '1h' })
    await w.advance(HOUR_MS)
    expect(s.calls).toEqual(['start as a: Sweep', 'start as orc in p2: Sort'])
  })

  it('says why it could not start, in the run and to its maker', async () => {
    const s = starting()
    s.behaviour.fails = 'This project is not trusted.'
    const w = s.run()
    w.daily({ projectId: 'p1' })
    await w.advance(HOUR_MS)
    expect(w.only().runs).toMatchObject([{ result: 'failed', why: 'This project is not trusted.' }])
    expect(w.sent(PERSON, 'centralu').map((m) => m.body).join()).toContain('This project is not trusted.')
  })
})

describe('runs of a new session that overlap or were cut off', () => {
  it('starts no second one while the first still starts', async () => {
    const s = starting()
    let begun = 0
    const w = s.run({ schedules: { ...s.schedules, startForPerson: () => (begun++, new Promise(() => {})) } })
    w.schedules.save({ text: 'Slow', projectId: 'p1', every: '* * * * *' }, undefined)
    await w.advance(3 * MINUTE_MS)
    expect(begun).toBe(1)
  })

  it('starts a one-time one once, however often it is run by hand while it starts and when its time comes', async () => {
    const s = starting()
    const done: ((r: { child: { id: string } } | { error: string }) => void)[] = []
    const w = s.run({ schedules: { ...s.schedules, startForPerson: () => new Promise((answer) => void done.push(answer)) } })
    const { id } = w.schedules.save({ text: 'Slow', projectId: 'p1', at: '2m' }, undefined)
    const first = w.schedules.act(id, 'run')
    await w.schedules.act(id, 'run')
    await w.advance(5 * MINUTE_MS)
    expect(done).toHaveLength(1)
    done[0]!({ error: 'no room' })
    await expect(first).rejects.toThrow('no room')
    await w.advance(MINUTE_MS)
    expect(done).toHaveLength(2)
  })

  it('starts none beside one of the project it was for before', async () => {
    const s = starting()
    let begun = 0
    const w = s.run({ schedules: { ...s.schedules, startForPerson: () => (begun++, new Promise(() => {})) } })
    const { id } = w.schedules.save({ text: 'Slow', projectId: 'p1', every: '* * * * *' }, undefined)
    await w.advance(MINUTE_MS)
    w.schedules.save({ id, text: 'Slow', projectId: 'p2' }, undefined)
    await w.advance(2 * MINUTE_MS)
    expect(begun).toBe(1)
  })

  it('archives the session of every earlier run that is still there, also when one was cut off between', async () => {
    const s = starting()
    const w = s.run()
    const { id } = w.daily({ projectId: 'p1' })
    await w.schedules.act(id, 'run')
    w.clock.t += MINUTE_MS
    await w.schedules.act(id, 'run')
    w.clock.t += MINUTE_MS
    w.stop()
    const cut = s.run({ store: w.store, clock: w.clock, schedules: { ...s.schedules, archiveIfAtRest: async () => ({}), startForPerson: () => new Promise(() => {}) } })
    void cut.schedules.act(id, 'run')
    cut.stop()
    w.clock.t += MINUTE_MS
    s.archived.length = 0
    const next = s.run({ store: w.store, clock: w.clock })
    Object.assign(next.table, { n1: { name: 'n1', projectId: 'p1' }, n2: { name: 'n2', projectId: 'p1' } })
    await next.advance(HOUR_MS)
    expect(s.archived).toEqual(['n2', 'n1'])
  })

  it('archives the one that took over from the run before', async () => {
    const s = starting()
    const w = s.run()
    const { id } = w.daily({ projectId: 'p1' })
    await w.schedules.act(id, 'run')
    expect(w.hooks.schedulesMove?.('n1', 'w')).toEqual([])
    await w.schedules.act(id, 'run')
    expect(s.archived).toEqual(['w'])
  })

  it('leaves the session it went to before it was given a new one each time', async () => {
    const s = starting()
    const w = s.run()
    const { id } = w.daily()
    await w.schedules.act(id, 'run')
    w.schedules.save({ id, text: 'Check the build', projectId: 'p1' }, undefined)
    await w.schedules.act(id, 'run')
    expect(s.calls).toEqual(['start in p1: Check the build'])
  })

  it('still knows the run before after many that failed or were skipped', async () => {
    let signedOut: string | null = null
    const w = open({ signIns: { signedOut: async () => signedOut } })
    const { id } = w.hooks.mail!.schedules.add('a', { to: { sessionId: 'b' }, text: 'Look', needsReply: false, every: '0 9 * * *' })
    w.behaviour.hold = new Promise(() => {})
    await w.schedules.act(id, 'run')
    for (let n = 0; n < 4; n++) {
      await w.advance(DAY_MS)
      signedOut = 'Codex'
      await w.schedules.act(id, 'run').catch(() => {})
      signedOut = null
    }
    expect(results(w).filter((r) => r === 'sent')).toHaveLength(1)
    await w.advance(DAY_MS)
    expect(w.sent(at('b'), at('a'))).toHaveLength(1)
  })
})

describe('mail to oneself', () => {
  it('arrives as a note from Centralu, which needs no answer', async () => {
    const w = open()
    w.hooks.mail!.schedules.add('a', { to: 'self', text: 'Look at the run', needsReply: false, at: '30m' })
    await w.advance(30 * MINUTE_MS)
    expect(w.sent(at('a'), 'centralu')).toMatchObject([{ body: 'scheduled Look at the run', needsReply: false }])
    expect(w.schedules.list()).toEqual([])
  })
})

describe('who ends and who keeps a schedule', () => {
  const three = () => {
    const w = open()
    const { add } = w.hooks.mail!.schedules
    add('a', { to: 'self', text: 'mine', needsReply: false, every: '0 9 * * *' })
    add('a', { to: { project: null }, text: 'new', needsReply: true, every: '0 9 * * *' })
    add('c', { to: { sessionId: 'a' }, text: 'to alpha', needsReply: true, every: '0 9 * * *' })
    w.daily()
    return w
  }
  const texts = (w: ReturnType<typeof open>) => w.schedules.list().map((s) => s.text)

  it('ends with the session that made it or that it goes to, and a maker elsewhere is told', () => {
    const w = three()
    expect(w.hooks.lostWith?.('a')).toEqual({ questions: [], schedules: ['mine', 'new', 'to alpha'] })
    w.hooks.sessionGone('a', { deleted: false, heir: false })
    expect(texts(w)).toEqual(['Check the build'])
    expect(w.sent(at('c'), 'centralu').map((m) => m.body)).toEqual(['schedule-ended to alpha by a'])
  })

  it('moves with a handoff, and runs in the name of the one that took over', async () => {
    const w = three()
    expect(w.hooks.schedulesMove?.('a', 'w')).toHaveLength(3)
    w.hooks.sessionGone('a', { deleted: false, heir: true })
    expect(texts(w)).toHaveLength(4)
    await w.advance(HOUR_MS)
    expect(w.sent(at('w'), at('c'))).toHaveLength(1)
    expect(w.sent(at('w'), 'centralu').map((m) => m.body).join()).toContain('mine')
  })

  it('still goes to the parent of the one that made it after a handoff', async () => {
    const w = open()
    w.hooks.mail!.schedules.add('w', { to: 'parent', text: 'Report', needsReply: false, every: '0 9 * * *' })
    w.hooks.schedulesMove?.('w', 'b')
    await w.advance(HOUR_MS)
    expect(w.sent(at('a'), at('b')).map((m) => m.body)).toEqual(['Report'])
  })

  it('ends with the parent it goes to, whose dialog names it', () => {
    const w = open()
    w.hooks.mail!.schedules.add('w', { to: 'parent', text: 'Report', needsReply: false, every: '0 9 * * *' })
    expect(w.hooks.lostWith?.('a')?.schedules).toEqual(['Report'])
    w.hooks.sessionGone('a', { deleted: false, heir: false })
    expect(w.schedules.list()).toEqual([])
  })

  it('ends with its project', () => {
    const w = three()
    w.daily({ projectId: 'p2' })
    w.hooks.projectGone?.('p2')
    expect(w.schedules.list()).toHaveLength(4)
  })

  it('names the open questions to the person that an archived session takes with it', () => {
    const w = open()
    w.mail.send(at('a'), { to: PERSON, text: 'Merge now?\nMore', needsReply: true })
    w.mail.send(at('a'), { to: PERSON, text: 'Done', needsReply: false })
    w.mail.send(at('a'), { to: at('b'), text: 'And you?', needsReply: true })
    expect(w.hooks.lostWith?.('a')).toEqual({ questions: ['Merge now?'], schedules: [] })
  })
})

describe("a mini app's tool", () => {
  const BOARD = { miniapp: { projectId: 'p1', appId: 'board' }, name: 'Board', tool: 'look' }
  const HOURLY = { text: 'Board: Look', every: '0 * * * *' }

  function calling(opts: Opts = {}) {
    const calls: { maker: string | null; call: unknown; done(runId: string): void; fail(why: string): void }[] = []
    const callApp: NonNullable<Opts['schedules']>['callApp'] = (maker, call) => new Promise((done, fail) => calls.push({ maker, call, done, fail: (why) => fail(new Error(why)) }))
    const w = open({ schedules: { ...starting().schedules, callApp }, ...opts })
    const settle = async (how: (c: (typeof calls)[number]) => void) => {
      how(calls.at(-1)!)
      await w.advance(0)
    }
    const agents = w.hooks.mail!.schedules
    return { ...w, calls, settle, byPerson: () => w.schedules.save({ ...HOURLY, projectId: 'p1', appId: 'board', tool: 'look' }, undefined), byAgent: (over = {}) => agents.add('a', { ...HOURLY, to: { ...BOARD, input: { tellMe: true } }, needsReply: false, ...over }) }
  }

  it('is called at its time, for the person and as the agent that made it, and nobody gets mail', async () => {
    const w = calling()
    expect(w.byPerson()).toMatchObject({ text: 'Board: Look', to: { kind: 'miniapp', projectId: 'p1', appId: 'board', tool: 'look', name: 'Board' } })
    w.byAgent()
    await w.advance(HOUR_MS)
    expect(w.calls.map(({ maker, call }) => [maker, call])).toEqual([[null, BOARD], ['a', { ...BOARD, input: { tellMe: true } }]])
    w.calls.forEach((c, i) => c.done(`run_${i}`))
    await w.advance(0)
    expect(w.schedules.list().map((s) => s.runs)).toMatchObject([[{ result: 'sent', runId: 'run_0', sessionId: null, mailId: null }], [{ result: 'sent', runId: 'run_1' }]])
    expect([w.sent(PERSON, 'centralu'), w.sent(at('a'), 'centralu')]).toEqual([[], []])
  })

  it('is not called again while its call still runs, and is once that is over', async () => {
    const w = calling()
    w.byPerson()
    await w.advance(2 * HOUR_MS)
    expect(w.calls).toHaveLength(1)
    expect(results(w)).toEqual(['skipped', 'sent'])
    await w.settle((c) => c.done('run_1'))
    await w.advance(HOUR_MS)
    expect(w.calls).toHaveLength(2)
  })

  it('tells its maker once that a call failed, until one works', async () => {
    const w = calling()
    w.byAgent()
    const told = () => w.sent(at('a'), 'centralu').map((m) => m.body)
    for (const how of ['fail', 'fail', 'done', 'fail'] as const) {
      await w.advance(HOUR_MS)
      await w.settle((c) => c[how]('gh is signed out'))
    }
    expect(told()).toEqual(['schedule-failed Board: Look: gh is signed out', 'schedule-failed Board: Look: gh is signed out'])
    expect(results(w)).toEqual(['failed', 'sent', 'failed'])
  })

  it('runs once for one time, and is told when that failed', async () => {
    const w = calling()
    w.byAgent({ every: undefined, at: '30m' })
    await w.advance(HOUR_MS)
    await w.settle((c) => c.fail('gone'))
    await w.advance(HOUR_MS)
    expect([w.calls.length, w.schedules.list(), w.sent(at('a'), 'centralu').length]).toEqual([1, [], 1])
  })

  it('goes on after a host that ended during its call', async () => {
    const w = calling()
    w.byPerson()
    await w.advance(HOUR_MS)
    w.stop()
    w.clock.t += MINUTE_MS
    const next = calling({ store: w.store, clock: w.clock })
    await next.advance(HOUR_MS)
    expect(next.calls).toHaveLength(1)
  })

  it('keeps what an agent gives the tool when the person changes the time, and moves with its maker', async () => {
    const w = calling()
    const { id } = w.byAgent()
    w.schedules.save({ id, text: 'Board: Look', projectId: 'p1', appId: 'board', tool: 'look', every: '30 * * * *' }, undefined)
    w.hooks.schedulesMove?.('a', 'w')
    await w.advance(HOUR_MS)
    expect(w.calls).toMatchObject([{ maker: 'w', call: { input: { tellMe: true } } }])
  })

  it('tells nobody that a call failed once the schedule is gone, and the one that took over when it moved', async () => {
    const w = calling()
    const first = w.byAgent()
    await w.advance(HOUR_MS)
    w.hooks.mail!.schedules.remove('a', first.id)
    await w.settle((c) => c.fail('gone'))
    expect(w.sent(at('a'), 'centralu')).toEqual([])
    w.byAgent()
    await w.advance(HOUR_MS)
    w.hooks.schedulesMove?.('a', 'w')
    await w.settle((c) => c.fail('gone'))
    expect([w.sent(at('a'), 'centralu').length, w.sent(at('w'), 'centralu').length]).toEqual([0, 1])
  })

  it('shows the name it has now, and the last one once it is gone, also when its time is changed then', () => {
    const miniapps = new Map([['board', 'Board']])
    const w = calling({ miniapps })
    const { id } = w.byPerson()
    w.byAgent()
    const names = () => w.schedules.list().map((s) => s.to.name)
    miniapps.set('board', 'Big board')
    expect(names()).toEqual(['Big board', 'Big board'])
    miniapps.clear()
    w.schedules.save({ id, text: 'Board: Look', projectId: 'p1', appId: 'board', tool: 'look', every: '30 * * * *' }, undefined)
    expect(names()).toEqual(['Board', 'Board'])
  })

  it('takes no mini app or tool that is not there', () => {
    const w = calling()
    expect(() => w.schedules.save({ ...HOURLY, projectId: 'p1', appId: 'nowhere', tool: 'look' }, undefined)).toThrow(/bad_schedule/)
    expect(() => w.schedules.save({ ...HOURLY, projectId: 'p1', appId: 'board' }, undefined)).toThrow(/bad_schedule/)
  })
})

describe('the window', () => {
  it('pauses, resumes without making up what was paused, runs now and deletes', async () => {
    const w = open()
    const { id } = w.daily()
    await w.schedules.act(id, 'pause')
    expect(w.only()).toMatchObject({ paused: true, next: null, can: ['run', 'resume', 'edit', 'delete'] })
    await w.advance(2 * DAY_MS)
    await w.schedules.act(id, 'resume')
    await w.advance(30 * MINUTE_MS)
    expect(w.sent(at('b'))).toEqual([])
    await w.schedules.act(id, 'run')
    expect(w.sent(at('b'))).toHaveLength(1)
    await w.schedules.act(id, 'delete')
    expect(w.schedules.list()).toEqual([])
    await expect(w.schedules.act(id, 'run')).rejects.toThrow(/bad_schedule/)
  })

  it('keeps a one-time schedule whose run by hand failed, and uses it up when it worked', async () => {
    let signedOut: string | null = 'Codex'
    const w = open({ signIns: { signedOut: async () => signedOut } })
    const { id } = w.hooks.mail!.schedules.add('a', { to: { sessionId: 'b' }, text: 'Once', needsReply: true, at: '2027-01-05 09:00' })
    await expect(w.schedules.act(id, 'run')).rejects.toThrow(/signed_out/)
    expect(w.only()).toMatchObject({ id, at: '2027-01-05 09:00' })
    signedOut = null
    await w.schedules.act(id, 'run')
    expect(w.schedules.list()).toEqual([])
    expect(w.sent(at('b'), at('a'))).toHaveLength(1)
  })

  it('sends what it says now when it is changed while a run begins', async () => {
    const asked: ((tool: null) => void)[] = []
    const w = open({ signIns: { signedOut: () => new Promise((done) => asked.push(done)) } })
    const { id } = w.hooks.mail!.schedules.add('a', { to: { sessionId: 'b' }, text: 'old', needsReply: true, every: '0 9 * * *' })
    await w.advance(HOUR_MS)
    w.schedules.save({ id, text: 'new' }, undefined)
    asked.splice(0).forEach((done) => done(null))
    await w.advance(MINUTE_MS)
    asked.splice(0).forEach((done) => done(null))
    await w.advance(0)
    expect(w.sent(at('b'), at('a')).map((m) => m.body)).toEqual(['new'])
  })

  it('sends once at the time a repeat that already ran is changed to', async () => {
    const w = open()
    const { id } = w.daily()
    await w.advance(HOUR_MS)
    w.answer('b')
    await w.advance(MINUTE_MS)
    w.schedules.save({ id, text: 'Once more', at: '30m' }, undefined)
    expect(w.only().next).toBe(w.clock.t + 30 * MINUTE_MS)
    await w.advance(30 * MINUTE_MS)
    expect(w.sent(at('b')).map((m) => m.body).sort()).toEqual(['Check the build', 'Once more'])
    expect(w.schedules.list()).toEqual([])
  })

  it('goes to another session though the one before still owes its answer', async () => {
    const w = open()
    const { id } = w.daily()
    await w.advance(HOUR_MS)
    w.schedules.save({ id, text: 'Check the build', sessionId: 'c' }, undefined)
    await w.advance(DAY_MS)
    expect(w.sent(at('c'))).toHaveLength(1)
  })

  it('takes a new text for a paused one-time schedule whose time is past', async () => {
    const w = open()
    const { id, at: time } = w.schedules.save({ text: 'old', sessionId: 'b', at: '30m' }, undefined)
    await w.schedules.act(id, 'pause')
    await w.advance(HOUR_MS)
    expect(w.schedules.save({ id, text: 'new', at: time }, undefined)).toMatchObject({ text: 'new', at: time })
  })

  it("leaves an agent's own project as it was when it is given back", () => {
    const s = starting()
    const w = s.run()
    const { id } = w.hooks.mail!.schedules.add('a', { to: { project: null }, text: 'old', needsReply: true, every: '0 9 * * *' })
    w.schedules.save({ id, text: 'new', projectId: 'p1' }, undefined)
    return w.advance(HOUR_MS).then(() => expect(s.calls).toEqual(['start as a: new']))
  })

  it('changes the text and leaves everything it was not given, an agent as maker and a repeat of its own included', () => {
    const w = open()
    const made = w.schedules.agents.add('a', { to: 'self', text: 'old', needsReply: false, every: '*/7 3 * * *' })
    const saved = w.schedules.save({ id: made.id, text: 'new', every: '*/7 3 * * *', sessionId: 'a' }, undefined)
    expect(saved).toEqual({ ...made, text: 'new' })
    expect(w.schedules.save({ id: made.id, text: 'newer' }, undefined)).toEqual({ ...made, text: 'newer' })
    expect(w.schedules.save({ id: made.id, text: 'newer', projectId: 'p1', at: '2027-01-05 10:00' }, undefined)).toMatchObject({ id: made.id, at: '2027-01-05 10:00', to: { kind: 'new', projectId: 'p1' }, by: { sessionId: 'a' } })
    expect(w.only().every).toBeUndefined()
  })
})
