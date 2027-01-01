import { randomBytes } from 'node:crypto'
import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CENTRALU } from '../kernel/address.js'
import { DAY_MS } from '../kernel/time-constants.js'
import { saveSecret } from '../dev-services/secret-files.js'
import { realOs } from '../os/real.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { at, hostWorld } from './host-mail.test-helpers.js'
import { REMINDER_MS } from './reminders.js'
import { plansOf } from '../dev-services/stored-rows.test-helpers.js'

const worlds: ReturnType<typeof hostWorld>[] = []
afterEach(() => {
  for (const w of worlds.splice(0)) w.stop()
})
const world = () => {
  const w = hostWorld()
  worlds.push(w)
  w.afterReady()
  return w
}
const [A, B, C] = [at('a'), at('b'), at('c')]
const send = (w: ReturnType<typeof world>, text: string, needsReply = false, from = A, to = B) => {
  w.clock.t += 10
  return w.mailbox.send(from, { to, text, needsReply })
}
const dbOf = (w: ReturnType<typeof world>) => (w.store as unknown as { db: Database.Database }).db
const notices = (w: ReturnType<typeof world>, to: string) => w.store.mailbox.messages.feedOf(to, { limit: 20 }).filter((m) => m.sender === CENTRALU)

describe('delivery', () => {
  it('gives one mail whole and marks it read', async () => {
    const w = world()
    const m = send(w, 'Merge it.')
    await w.advance(0)
    expect(w.to('b')).toHaveLength(1)
    expect(w.to('b')[0]!.input.text).toBe(`delivered ${m.id}: Merge it.`)
    expect(w.row(m.id, B)).toMatchObject({ deliveredAt: expect.any(Number), readAt: expect.any(Number) })
  })

  it('gives several in one input as one list, and leaves them unread', async () => {
    const w = world()
    w.states.set('b', { kind: 'busy', why: 'turn' })
    const [one, two] = [send(w, 'First.'), send(w, 'Second.', true)]
    await w.advance(0)
    expect(w.to('b')).toEqual([])
    w.states.delete('b')
    w.delivery.poke('b')
    await w.advance(0)
    expect(w.to('b')).toHaveLength(1)
    const text = w.to('b')[0]!.input.text
    expect(text).toContain(one.id)
    expect(text).toContain(two.id)
    expect(text).not.toContain('> First.')
    for (const m of [one, two]) expect(w.row(m.id, B)).toMatchObject({ deliveredAt: expect.any(Number), readAt: null })
  })

  it('joins a turn its tool takes input into, as the input of that turn', async () => {
    const w = world()
    w.states.set('b', { kind: 'ready', live: true, quiet: true, joins: 'turn' })
    const m = send(w, 'Also the docs.')
    await w.advance(0)
    expect(w.to('b')).toHaveLength(1)
    expect(w.to('b')[0]!.input.stillGoes?.()).toBe(true)
    expect(w.row(m.id, B)?.deliveredAt).not.toBeNull()
  })

  it('tries a delivery that failed again at the next sweep, not before, and gives it once it goes', async () => {
    const w = world()
    w.behaviour.fail = new Error('the tool did not start')
    const m = send(w, 'Merge it.')
    await w.advance(0)
    expect(w.to('b')).toHaveLength(1)
    expect(w.row(m.id, B)?.deliveredAt).toBeNull()
    w.behaviour.fail = null
    await w.advance(59_000)
    expect(w.to('b')).toHaveLength(1)
    await w.advance(1_000)
    expect(w.to('b')).toHaveLength(2)
    expect(w.row(m.id, B)?.deliveredAt).not.toBeNull()
  })

  it('that always fails is tried once, then once a minute, also when each failure changes the session, and while it waits for an answer (#3612)', async () => {
    for (const [changes, waits] of [[false, false], [true, false], [true, true]]) {
      const w = world()
      if (waits) w.states.set('b', { kind: 'ready', live: true, quiet: true, joins: 'wait' })
      w.behaviour.fail = new Error('the tool refused it')
      w.behaviour.failing = (id) => changes && w.to(id).length < 200 && w.delivery.poke(id)
      send(w, 'Merge it.')
      await w.advance(0)
      expect(w.to('b')).toHaveLength(1)
      await w.advance(60 * 60_000)
      expect(w.to('b')).toHaveLength(61)
    }
  })

  it('that failed waits for the sweep also beside one that the tool holds unread', async () => {
    const w = world()
    w.behaviour.hold = new Promise(() => {})
    w.behaviour.failing = () => w.to('b').length < 200 && w.delivery.poke('b')
    send(w, 'First.')
    await w.advance(0)
    w.to('b')[0]!.input.unread?.()
    w.behaviour.hold = null
    w.behaviour.fail = new Error('the tool refused it')
    send(w, 'Second.')
    await w.advance(0)
    expect(w.to('b')).toHaveLength(2)
  })

  it('goes with the next mail, before it, when it failed', async () => {
    const w = world()
    w.behaviour.fail = new Error('the tool refused it')
    const one = send(w, 'First.')
    await w.advance(0)
    w.behaviour.fail = null
    w.delivery.poke('b')
    await w.advance(0)
    expect(w.to('b')).toHaveLength(1)
    const two = send(w, 'Second.')
    await w.advance(0)
    expect(w.to('b')[1]!.input.listed?.map((l) => l.messageId)).toEqual([one.id, two.id])
  })

  it('that did not get into a running turn opens its own at the end of it, and waits for the sweep only when that fails', async () => {
    const w = world()
    w.states.set('b', { kind: 'ready', live: true, quiet: true, joins: 'turn' })
    w.behaviour.fail = new Error('the turn was over')
    w.behaviour.failing = () => w.states.delete('b')
    const m = send(w, 'Also the docs.')
    await w.advance(0)
    for (let i = 0; i < 2; i++) {
      w.delivery.poke('b')
      await w.advance(0)
      expect(w.to('b')).toHaveLength(2)
    }
    w.behaviour.fail = null
    await w.advance(60_000)
    expect(w.to('b')).toHaveLength(3)
    expect(w.row(m.id, B)?.deliveredAt).not.toBeNull()
  })
})

describe('the sweep', () => {
  it('reads neither all mail nor every unsettled note: each read goes by an index of what may be due', async () => {
    const w = world()
    send(w, 'Done.')
    send(w, 'Which branch?', true)
    await w.advance(0)
    const plan = plansOf(w.store, () => void w.delivery.sweep())
    expect(plan).toContainEqual(expect.stringContaining('INDEX mail_notices'))
    expect(plan.filter((d) => /^SCAN (m|mail)\b|mail_recipients_open/.test(d) || /^SCAN r$/.test(d))).toEqual([])
  })

  it('goes on for the other sessions while a tool has not yet read the mail a sweep gave it', async () => {
    const w = world()
    w.behaviour.fail = new Error('the tool did not start')
    send(w, 'Merge it.')
    await w.advance(0)
    w.behaviour.fail = null
    w.behaviour.hold = new Promise(() => {})
    await w.advance(60_000)
    expect(w.to('b')).toHaveLength(2)
    w.behaviour.hold = null
    w.behaviour.fail = new Error('the tool did not start')
    const other = send(w, 'And the docs.', false, A, C)
    await w.advance(0)
    w.behaviour.fail = null
    await w.advance(60_000)
    expect(w.row(other.id, C)?.deliveredAt).not.toBeNull()
  })
})

describe('mail left waiting for a session that is gone (#3242)', () => {
  const waiting = async (to: string, texts: readonly [string, boolean][] = [['Merge it.', false]]) => {
    const w = world()
    w.states.set(to, { kind: 'busy', why: 'turn' })
    const mails = texts.map(([text, needsReply]) => send(w, text, needsReply, A, at(to)))
    await w.advance(0)
    return { w, mails, leave: () => delete w.table[to] }
  }

  it('is settled at the next sweep, a note and an ask alike, and removed after 30 days, not 180', async () => {
    const { w, mails, leave } = await waiting('b', [['Merge it.', false], ['Which branch?', true]])
    leave()
    await w.advance(60_000)
    for (const m of mails) expect(w.row(m.id, B)).toMatchObject({ deliveredAt: null, readAt: null, releasedAt: expect.any(Number), releasedWhy: 'gone' })
    expect(w.store.mailbox.delivery.dueRecipients()).toEqual([])
    w.clock.t += 29 * DAY_MS
    await w.advance(60_000)
    for (const m of mails) expect(w.row(m.id, B)).toBeDefined()
    w.clock.t += DAY_MS
    await w.advance(60_000)
    for (const m of mails) expect(w.row(m.id, B)).toBeUndefined()
  })

  it('leaves mail that was delivered but not read, and mail on hold, as they are', async () => {
    const { w, mails: given } = await waiting('b', [['Merge it.', false], ['And the docs.', false]])
    w.states.delete('b')
    await w.advance(60_000)
    w.states.set('b', { kind: 'busy', why: 'turn' })
    const [held, late] = [send(w, 'Push it.'), send(w, 'Tag it.')]
    dbOf(w).prepare(`UPDATE mail_recipients SET held = 'policy' WHERE message_id = ?`).run(held.id)
    delete w.table.b
    await w.advance(60_000)
    for (const m of given) expect(w.row(m.id, B)).toMatchObject({ deliveredAt: expect.any(Number), readAt: null, releasedAt: null })
    expect(w.row(held.id, B)).toMatchObject({ held: 'policy', releasedAt: null })
    expect(w.row(late.id, B)).toMatchObject({ releasedWhy: 'gone' })
  })

  it('is settled for all such sessions in one transaction, and one that fails is tried again and holds up no other mail', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const w = world()
    for (const id of ['b', 'c', 'w']) w.states.set(id, { kind: 'busy', why: 'turn' })
    const [one, two, living] = [send(w, 'Merge it.'), send(w, 'Tag it.', false, A, C), send(w, 'Push it.', false, A, at('w'))]
    await w.advance(0)
    dbOf(w).exec(`CREATE TEMP TRIGGER fails BEFORE UPDATE OF released_at ON mail_recipients WHEN NEW.message_id = '${two.id}' BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
    delete w.table.b
    delete w.table.c
    w.states.delete('w')
    await w.advance(60_000)
    for (const [m, to] of [[one, B], [two, C]] as const) expect(w.row(m.id, to)).toMatchObject({ releasedAt: null })
    expect(w.row(living.id, at('w'))).toMatchObject({ deliveredAt: expect.any(Number) })
    expect(said.mock.calls.join(' ')).toContain('disk full')
    said.mockRestore()
    dbOf(w).exec('DROP TRIGGER fails')
    await w.advance(60_000)
    for (const [m, to] of [[one, B], [two, C]] as const) expect(w.row(m.id, to)).toMatchObject({ releasedWhy: 'gone' })
  })

  it('waits on while the session is only in a turn', async () => {
    const { w, mails } = await waiting('b')
    await w.advance(60_000)
    expect(w.row(mails[0]!.id, B)).toMatchObject({ deliveredAt: null, releasedAt: null })
  })

  it('reaches the session that took over, when it was handed over before', async () => {
    const { w, mails, leave } = await waiting('b')
    w.hooks.handOver?.('b', 'c', 'all', [])
    leave()
    await w.advance(60_000)
    expect(w.row(mails[0]!.id, C)).toMatchObject({ deliveredAt: expect.any(Number), releasedAt: null })
  })

  it("waits for the next Assistant, when it was sent to the Assistant's role", async () => {
    const { w, leave } = await waiting('orc', [])
    await w.tool('a', 'send', { to: 'assistant', text: 'Can you look?', kind: 'note' })
    const [mail] = w.store.mailbox.messages.feedOf(at('orc'), { limit: 1 })
    leave()
    await w.advance(60_000)
    expect(w.row(mail!.id, at('orc'))).toMatchObject({ deliveredAt: null, releasedAt: null })
    w.hooks.roleMoved?.('c')
    await w.advance(0)
    expect(w.row(mail!.id, C)).toMatchObject({ deliveredAt: expect.any(Number), releasedAt: null })
  })

  it('is settled only once a delivery on its way at the archive has failed', async () => {
    const w = world()
    let fail = (_: Error): void => {}
    w.behaviour.hold = new Promise((_, reject) => (fail = reject))
    const m = send(w, 'Merge it.')
    await w.advance(0)
    delete w.table.b
    await w.advance(60_000)
    expect(w.row(m.id, B)).toMatchObject({ attemptAt: expect.any(Number), releasedAt: null })
    fail(new Error('the process ended'))
    await w.advance(0)
    await w.advance(60_000)
    expect(w.row(m.id, B)).toMatchObject({ deliveredAt: null, releasedWhy: 'gone' })
  })
})

describe('the files of secrets given in a reply (#3014)', () => {
  const { promises } = realOs().files
  const { join } = realOs().paths.path
  let dir = ''
  beforeEach(() => {
    dir = tempRoot('cc-secret-sweep-')
    vi.stubEnv('CC_DATA_DIR', dir)
  })
  afterEach(() => removeTree(dir))
  const secret = async (ageMs: number) => {
    const { path } = await saveSecret(randomBytes(16).toString('hex'), 'marker-value-3014')
    const at = new Date(Date.now() - ageMs)
    await promises.utimes(path, at, at)
    return path
  }
  const left = () => promises.readdir(join(dir, 'secrets'))

  it('are deleted when the host starts, though it was off as they came due, and at a sweep after that', async () => {
    await secret(DAY_MS * 3)
    const young = await secret(60_000)
    const w = world()
    await vi.waitFor(async () => expect(await left()).toHaveLength(1))
    const due = new Date(Date.now() - DAY_MS)
    await promises.utimes(young, due, due)
    await w.advance(60_000)
    await vi.waitFor(async () => expect(await left()).toEqual([]))
  })

  it('that cannot be deleted hold up no mail, and the log names neither path nor value', async () => {
    const path = await secret(DAY_MS)
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(promises, 'rm').mockRejectedValueOnce(Object.assign(new Error(`EBUSY: '${path}'`), { code: 'EBUSY' }))
    const w = world()
    send(w, 'Merge it.')
    await w.advance(0)
    expect(w.to('b')).toHaveLength(1)
    await vi.waitFor(() => expect(said).toHaveBeenCalledWith('[mail] 1 secret file(s) older than a day could not be deleted (EBUSY); tried again at the next sweep'))
    vi.restoreAllMocks()
  })
})

describe('a stopped session', () => {
  const stopped = (w: ReturnType<typeof world>, at: number) => w.states.set('b', { kind: 'ready', live: true, quiet: true, stoppedAt: at })

  it('is not woken by the mail that waited at the stop, at a poke or a sweep', async () => {
    const w = world()
    w.states.set('b', { kind: 'busy', why: 'turn' })
    send(w, 'Which branch?', true)
    await w.advance(0)
    stopped(w, w.clock.t)
    w.delivery.poke('b')
    await w.advance(2 * 60_000)
    expect(w.to('b')).toEqual([])
  })

  it('is not woken by the mail that was on its way at the stop', async () => {
    const w = world()
    w.states.set('b', { kind: 'ready', live: true, quiet: true, joins: 'turn' })
    send(w, 'Which branch?', true)
    await w.advance(0)
    stopped(w, w.clock.t)
    expect(w.to('b')[0]!.input.stillGoes?.()).toBe(false)
  })

  it('is woken by mail sent after the stop also when a first message goes ahead of it', async () => {
    const w = world()
    w.states.set('b', { kind: 'busy', why: 'turn' })
    w.mailbox.notice(B, { body: 'Go on with "old".', facts: { opening: true } })
    stopped(w, w.clock.t)
    await w.advance(0)
    expect(w.to('b')).toEqual([])
    const fresh = send(w, 'Which branch?', true)
    await w.advance(0)
    await w.advance(60_000)
    expect(w.to('b').map((d) => [d.input.text.includes('Go on with'), d.input.text.includes(fresh.id)])).toEqual([[true, false], [false, true]])
  })

  it('is woken by mail sent after the stop, which takes what waited with it', async () => {
    const w = world()
    w.states.set('b', { kind: 'busy', why: 'turn' })
    const old = send(w, 'Which branch?', true)
    await w.advance(0)
    stopped(w, w.clock.t)
    const fresh = send(w, 'And the tests?')
    await w.advance(0)
    expect(w.to('b')).toHaveLength(1)
    expect(w.to('b')[0]!.input.text).toContain(old.id)
    expect(w.to('b')[0]!.input.text).toContain(fresh.id)
  })

  it('is not reminded while stopped, and is once it rests again after running', async () => {
    const w = world()
    send(w, 'Which branch?', true)
    await w.advance(0)
    w.endTurn('b')
    stopped(w, w.clock.t)
    await w.advance(REMINDER_MS.first + 2 * 60_000)
    expect(w.to('b').filter((d) => d.input.line === 'A reminder from Centralu')).toEqual([])
    w.states.delete('b')
    w.endTurn('b')
    await w.advance(REMINDER_MS.first + 2 * 60_000)
    expect(w.to('b').filter((d) => d.input.line === 'A reminder from Centralu')).toHaveLength(1)
  })
})

describe('the unanswered reminder', () => {
  const rests = async (w: ReturnType<typeof world>) => {
    await w.advance(0)
    w.endTurn('b')
  }
  const reminders = (w: ReturnType<typeof world>) => w.to('b').filter((d) => d.input.line === 'A reminder from Centralu')

  it('reminds 5 minutes after the reader came to rest, again 20 minutes after, then marks it handled and tells its sender', async () => {
    const w = world()
    const m = send(w, 'Which branch?', true)
    await rests(w)
    await w.advance(REMINDER_MS.first - 60_000)
    expect(reminders(w)).toEqual([])
    await w.advance(2 * 60_000)
    expect(reminders(w)).toHaveLength(1)
    expect(reminders(w)[0]!.input.text).toBe(`reminder ${m.id}`)
    w.endTurn('b')
    await w.advance(REMINDER_MS.again + 60_000)
    expect(reminders(w)).toHaveLength(2)
    expect(w.row(m.id, B)).toMatchObject({ settled: null, reminded: 2 })
    w.endTurn('b')
    await w.advance(REMINDER_MS.last + 60_000)
    expect(reminders(w)).toHaveLength(2)
    expect(w.row(m.id, B)).toMatchObject({ settled: 'done' })
    expect(notices(w, A).map((n) => n.body)).toEqual([`unanswered ${m.id} by b`])
  })

  it('reminds of an ask that a build from before the note mark wrote', async () => {
    const w = world()
    const db = dbOf(w)
    db.prepare(`INSERT INTO mail (id, sender, kind, needs_reply, root_id, body, created_at) VALUES ('old', ?, 'message', 1, 'old', 'Which branch?', ?)`).run(A, w.clock.t)
    db.prepare(`INSERT INTO mail_recipients (message_id, recipient, due_at, delivered_at, read_at) VALUES ('old', ?, ?, ?, ?)`).run(B, w.clock.t, w.clock.t, w.clock.t)
    await rests(w)
    await w.advance(REMINDER_MS.first + 60_000)
    expect(reminders(w).map((d) => d.input.text)).toEqual(['reminder old'])
  })

  it('counts a reminder only once the reader was given it, and tries one that failed at the next sweep', async () => {
    const w = world()
    const m = send(w, 'Which branch?', true)
    await rests(w)
    w.behaviour.fail = new Error('the tool did not start')
    await w.advance(REMINDER_MS.first + 60_000)
    expect(reminders(w).length).toBeGreaterThan(0)
    expect(w.row(m.id, B)).toMatchObject({ reminded: 0 })
    w.behaviour.fail = null
    const tried = reminders(w).length
    await w.advance(60_000)
    expect(reminders(w)).toHaveLength(tried + 1)
    expect(w.row(m.id, B)).toMatchObject({ reminded: 1 })
  })

  it('names every mail the reader waits to answer in one reminder', async () => {
    const w = world()
    const [one, two] = [send(w, 'Which branch?', true), send(w, 'Which tag?', true)]
    await rests(w)
    await w.advance(REMINDER_MS.first + 60_000)
    expect(reminders(w)).toHaveLength(1)
    expect(reminders(w)[0]!.input.text).toContain(one.id)
    expect(reminders(w)[0]!.input.text).toContain(two.id)
  })

  it('leaves out a mail its reader asked about since and waits on the answer to (the cycle rule)', async () => {
    const w = world()
    send(w, 'Which branch?', true)
    await rests(w)
    send(w, 'Do you mean the release?', true, B, A)
    await w.advance(REMINDER_MS.first + 60_000)
    expect(reminders(w)).toEqual([])
  })

  it('never reminds the person', async () => {
    const w = world()
    const m = send(w, 'Merge?', true, A, 'person')
    await w.advance(REMINDER_MS.first + REMINDER_MS.again + REMINDER_MS.last + 60_000)
    expect(w.delivered).toEqual([])
    expect(w.row(m.id, 'person')).toMatchObject({ settled: null, reminded: 0 })
  })
})

describe('a reader that stops owing replies', () => {
  it("tells each sender on the person's Stop, and leaves the mail owed, the one not delivered yet too", async () => {
    const w = world()
    const m = send(w, 'Which branch?', true)
    await w.advance(0)
    w.states.set('b', { kind: 'busy', why: 'turn' })
    const waiting = send(w, 'And the tests?', true)
    w.hooks.stopped?.('b', 'stopped')
    expect(w.row(m.id, B)).toMatchObject({ settled: null })
    expect(w.row(waiting.id, B)).toMatchObject({ settled: null, deliveredAt: null, releasedAt: null })
    expect(notices(w, A).map((n) => n.body).sort()).toEqual([`stopped ${m.id} by b: person`, `stopped ${waiting.id} by b: person`].sort())
  })

  it('a notice after a stop does not wake the stopped reader; a message after it does, and the notice goes with it', async () => {
    const w = world()
    w.hooks.stopped?.('b', 'stopped')
    w.clock.t += 10
    const n = w.mailbox.notice(B, { body: 'A child of yours stopped.', facts: {} })
    await w.advance(0)
    expect(w.to('b')).toEqual([])
    const m = send(w, 'Which branch?', true)
    await w.advance(0)
    const given = w.to('b').map((x) => x.input.text).join('\n')
    expect(given).toContain(n!.id)
    expect(given).toContain(m.id)
  })

  it('tells each sender once per mail, not once per stop: a reader stopped again before it answers tells nobody again (review L2)', async () => {
    const w = world()
    const m = send(w, 'Which branch?', true)
    await w.advance(0)
    w.hooks.stopped?.('b', 'stopped')
    w.hooks.runs?.('b')
    w.hooks.stopped?.('b', 'stopped')
    expect(notices(w, A).map((n) => n.body)).toEqual([`stopped ${m.id} by b: person`])
    const later = send(w, 'And the tests?', true)
    w.hooks.stopped?.('b', 'stopped')
    expect(notices(w, A).map((n) => n.body).sort()).toEqual([`stopped ${m.id} by b: person`, `stopped ${later.id} by b: person`].sort())
  })

  it('marks its mail handled and tells each sender when the reader is archived, or deleted', async () => {
    const w = world()
    const m = send(w, 'Which branch?', true)
    w.hooks.sessionGone('b', { deleted: false, heir: true })
    expect(w.row(m.id, B)).toMatchObject({ settled: 'done' })
    expect(notices(w, A).map((n) => n.body)).toEqual([`stopped ${m.id} by b: archived`])
    const n = send(w, 'And the tests?', true, A, C)
    w.hooks.sessionGone('c', { deleted: true, heir: true })
    expect(w.row(n.id, C)).toMatchObject({ settled: 'done' })
    expect(notices(w, A).map((x) => x.body)).toContainEqual(`stopped ${n.id} by c: deleted`)
  })

  it('tells nobody who wrote after the stop: that mail is given at once (#3368)', async () => {
    const w = world()
    const before = send(w, 'Which branch?', true, A, B)
    const at = w.clock.t
    w.clock.t += 1_000
    send(w, 'And the docs?', true, C, B)
    w.hooks.stopped?.('b', 'stopped', undefined, undefined, at)
    expect(notices(w, A).map((n) => n.body)).toEqual([`stopped ${before.id} by b: person`])
    expect(notices(w, C)).toEqual([])
  })

  it('names the session that stopped it: "you stopped it" to that one, "its parent stopped it" to the others (provisional, owner question Q3)', async () => {
    const w = world()
    const mine = send(w, 'Which branch?', true, A, B)
    const theirs = send(w, 'And the docs?', true, C, B)
    await w.advance(0)
    w.hooks.stopped?.('b', 'stopped', undefined, A)
    expect(w.row(mine.id, B)).toMatchObject({ settled: null })
    expect(w.row(theirs.id, B)).toMatchObject({ settled: null })
    expect(notices(w, A).map((n) => n.body)).toEqual([`stopped ${mine.id} by b: you`])
    expect(notices(w, C).map((n) => n.body)).toEqual([`stopped ${theirs.id} by b: parent`])
  })

  it('withdraws the mail an archived sender with no heir waits a reply to, and tells each reader once', async () => {
    const w = world()
    const m = send(w, 'Which branch?', true, A, B)
    w.hooks.sessionGone('a', { deleted: false, heir: false })
    expect(w.row(m.id, B)).toMatchObject({ settled: 'withdrawn' })
    expect(notices(w, B).map((n) => n.body)).toEqual([`sender-archived ${m.id} by a`])
  })

  it('leaves the mail of an archived sender that has an heir: replies go to the heir', async () => {
    const w = world()
    const m = send(w, 'Which branch?', true, A, B)
    w.hooks.sessionGone('a', { deleted: false, heir: true })
    expect(w.row(m.id, B)).toMatchObject({ settled: null })
    expect(notices(w, B)).toEqual([])
  })

  it('tells nothing for a stop the host made', async () => {
    const w = world()
    const m = send(w, 'Which branch?', true)
    w.hooks.stopped?.('b', 'quit')
    expect(w.row(m.id, B)).toMatchObject({ settled: null })
    expect(notices(w, A)).toEqual([])
  })
})
