import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Interruption } from '@cc/protocol'
import { PERSON } from '../kernel/address.js'
import { Starred } from '../kernel/rpc-error.js'
import { DAY_MS, HOUR_MS, MINUTE_MS } from '../kernel/time-constants.js'
import { MAIL_TEXTS } from '../tools/mail-texts.js'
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
  const w = hostWorld({ clock: { t: momentOf(START, NOW) ?? NaN }, texts: MAIL_TEXTS, ...opts })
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
      return behaviour.fails ? { error: behaviour.fails } : { child: { id: make() } as never }
    },
    archiveIfAtRest: async (id) => {
      calls.push(`archive ${id}`)
      if (behaviour.starred) throw new Starred()
      archived.push(id)
    },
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
    expect(w.only()).toMatchObject({ at: '2027-01-04 09:30', words: 'Jan 4 at 09:30' })
    await w.advance(90 * MINUTE_MS)
    expect(w.sent(at('b'))).toHaveLength(1)
    expect(w.schedules.list()).toEqual([])
  })

  it('tells its maker of a failed run once, until a run works again', async () => {
    const w = open({ signIns: { signedOut: async (id) => (id === 'b' && signedOut ? 'Codex' : null) } })
    let signedOut = true
    w.hooks.mail!.schedules.add('a', { to: { sessionId: 'b' }, text: 'Look', needsReply: true, every: '0 * * * *' })
    const told = () => w.sent(at('a'), 'centralu').filter((m) => m.body.includes('did not run'))
    await w.advance(3 * HOUR_MS)
    expect(told()).toHaveLength(1)
    expect(told()[0]!.body).toContain('The schedule "Look" (Every hour) did not run.')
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

  it('leaves the one before when it is starred, or when the person wrote in it', async () => {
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
    vi.spyOn(w.store.messages, 'personWroteSince').mockImplementation((id) => id === 'n2')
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

describe('mail to oneself', () => {
  it('arrives as a note from Centralu, which needs no answer', async () => {
    const w = open()
    w.hooks.mail!.schedules.add('a', { to: 'self', text: 'Look at the run', needsReply: false, at: '30m' })
    await w.advance(30 * MINUTE_MS)
    expect(w.sent(at('a'), 'centralu')).toMatchObject([{ body: '[Centralu] Notice: You scheduled this for now:\n> Look at the run', needsReply: false }])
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
    expect(w.sent(at('c'), 'centralu').map((m) => m.body)).toEqual(['[Centralu] Notice: "alpha" (a) was archived, so your schedule "to alpha" (Every day at 09:00) for it ended.'])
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
    await expect(w.schedules.act(id, 'run')).rejects.toThrow(/no schedule/)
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

  it.each([
    [{ every: '0 9 * * *' }, /name a session or a project/],
    [{ sessionId: 'nobody', every: '0 9 * * *' }, /nobody/],
    [{ sessionId: 'b' }, /give at for one time or every/],
    [{ sessionId: 'b', at: '30m', every: '0 9 * * *' }, /one of the two/],
    [{ sessionId: 'b', at: 'soon' }, /not a time/],
    [{ sessionId: 'b', at: '2027-01-04 07:59' }, /is past: it is 2027-01-04 08:00/],
    [{ sessionId: 'b', every: '0 9 30 2 *' }, /no repeat with a next time/],
  ])('refuses %j', (wanted, why) => {
    const w = open()
    expect(() => w.schedules.save({ text: 'x', ...wanted }, undefined)).toThrow(why)
    expect(w.schedules.list()).toEqual([])
  })
})
