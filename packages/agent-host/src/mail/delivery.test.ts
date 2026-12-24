import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CENTRALU } from '../kernel/address.js'
import { DAY_MS } from '../kernel/time-constants.js'
import { saveSecret } from '../dev-services/secret-files.js'
import { realOs } from '../os/real.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { at, hostWorld } from './host-mail.test-helpers.js'
import { REMINDER_MS } from './reminders.js'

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
    w.states.set('b', { kind: 'ready', live: true, quiet: false, joins: true })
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
})

describe('the sweep', () => {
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
  const stopped = (w: ReturnType<typeof world>, at: number) => w.states.set('b', { kind: 'ready', live: true, quiet: false, stoppedAt: at })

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
    w.states.set('b', { kind: 'ready', live: true, quiet: false, joins: true })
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
