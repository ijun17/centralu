import { afterEach, describe, expect, it } from 'vitest'
import { CENTRALU } from './address.js'
import { at, hostWorld } from './host-mail.test-helpers.js'
import { REMINDER_MS } from './reminders.js'

/**
 * Delivery, the unanswered reminder and the stop notice over the host's mail as main.ts wires it (#2633, docs/agent-host/tool-profiles.md
 * "Mail"): every mail wakes its reader, all that waits goes in one input, and a reader that rests on mail it must answer is reminded
 */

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
const notices = (w: ReturnType<typeof world>, to: string) => w.store.mailbox.feedOf(to, { limit: 20 }).filter((m) => m.sender === CENTRALU)

describe('delivery', () => {
  it('gives one mail whole, as W7, and marks it read', async () => {
    const w = world()
    const m = send(w, 'Merge it.')
    await w.advance(0)
    expect(w.to('b')).toHaveLength(1)
    expect(w.to('b')[0]!.input.text).toMatch(new RegExp(`^\\[Centralu\\] Mail from "alpha" \\(a\\), an agent, not the person\\. It needs no reply\\. Id: ${m.id}\\n> Merge it\\.`))
    expect(w.row(m.id, B)).toMatchObject({ deliveredAt: expect.any(Number), readAt: expect.any(Number) })
  })

  it('gives several in one input as the W9 list, and leaves them unread', async () => {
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
    expect(w.to('b')[0]!.input).toMatchObject({ joins: true })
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

describe('the unanswered reminder', () => {
  /** B took the mail and its turn ended: its rest starts */
  const rests = async (w: ReturnType<typeof world>) => {
    await w.advance(0)
    w.endTurn('b')
  }
  const reminders = (w: ReturnType<typeof world>) => w.to('b').filter((d) => d.input.line === 'A reminder from Centralu')

  it('reminds 5 minutes after the reader came to rest, again 20 minutes after, then marks it handled and tells its sender (W18)', async () => {
    const w = world()
    const m = send(w, 'Which branch?', true)
    await rests(w)
    await w.advance(REMINDER_MS.first - 60_000)
    expect(reminders(w)).toEqual([])
    // The sweep that runs once a minute finds it due
    await w.advance(2 * 60_000)
    expect(reminders(w)).toHaveLength(1)
    expect(reminders(w)[0]!.input.text).toContain(`- ${m.id} from "alpha" (a)`)
    w.endTurn('b')
    await w.advance(REMINDER_MS.again + 60_000)
    expect(reminders(w)).toHaveLength(2)
    expect(w.row(m.id, B)).toMatchObject({ settled: null, reminded: 2 })
    w.endTurn('b')
    await w.advance(REMINDER_MS.last + 60_000)
    expect(reminders(w)).toHaveLength(2)
    expect(w.row(m.id, B)).toMatchObject({ settled: 'done' })
    expect(notices(w, A).map((n) => n.body)).toEqual([expect.stringContaining(`did not answer your ${m.id} "Which branch?" after two reminders`)])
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

describe('a reader that stops owing replies (W19)', () => {
  it("tells each sender on the person's Stop, and marks the mail handled", async () => {
    const w = world()
    const m = send(w, 'Which branch?', true)
    await w.advance(0)
    w.hooks.stopped?.('b', 'stopped')
    expect(w.row(m.id, B)).toMatchObject({ settled: 'done' })
    expect(notices(w, A).map((n) => n.body)).toEqual([`[Centralu] Notice: "beta" (b) stopped (the person stopped it) without answering your ${m.id} "Which branch?", so Centralu marked it handled. Needs no reply.`])
  })

  it('marks its mail handled and tells each sender when the reader is archived, or deleted', async () => {
    const w = world()
    const m = send(w, 'Which branch?', true)
    w.hooks.sessionGone('b', { deleted: false, heir: true })
    expect(w.row(m.id, B)).toMatchObject({ settled: 'done' })
    expect(notices(w, A).map((n) => n.body)).toEqual([expect.stringContaining('(it was archived) without answering your')])
    const n = send(w, 'And the tests?', true, A, C)
    w.hooks.sessionGone('c', { deleted: true, heir: true })
    expect(w.row(n.id, C)).toMatchObject({ settled: 'done' })
    expect(notices(w, A).map((x) => x.body)).toContainEqual(expect.stringContaining('(it was deleted) without answering your'))
  })

  it('names the session that stopped it: "you stopped it" to that one, "its parent stopped it" to the others (provisional, owner question Q3)', async () => {
    const w = world()
    const mine = send(w, 'Which branch?', true, A, B)
    const theirs = send(w, 'And the docs?', true, C, B)
    await w.advance(0)
    w.hooks.stopped?.('b', 'stopped', undefined, 'a')
    expect(w.row(mine.id, B)).toMatchObject({ settled: 'done' })
    expect(w.row(theirs.id, B)).toMatchObject({ settled: 'done' })
    expect(notices(w, A).map((n) => n.body)).toEqual([expect.stringContaining('stopped (you stopped it) without answering your')])
    expect(notices(w, C).map((n) => n.body)).toEqual([expect.stringContaining('stopped (its parent stopped it) without answering your')])
  })

  it('withdraws the mail an archived sender with no heir waits a reply to, and tells each reader once (design §12)', async () => {
    const w = world()
    const m = send(w, 'Which branch?', true, A, B)
    w.hooks.sessionGone('a', { deleted: false, heir: false })
    expect(w.row(m.id, B)).toMatchObject({ settled: 'withdrawn' })
    expect(notices(w, B).map((n) => n.body)).toEqual([`[Centralu] Notice: "alpha" (a) was archived, so Centralu withdrew its ${m.id} "Which branch?". Needs no reply.`])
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
