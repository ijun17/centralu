import { afterEach, describe, expect, it } from 'vitest'
import type { MailItem } from '@cc/protocol'
import { MailMock, mockSessionParty } from '../packages/platform/src/mock/mail.js'
import { MockClock } from '../packages/platform/src/mock/clock.js'
import { at, hostWorld } from '../packages/agent-host/src/mail/host-mail.test-helpers.js'
import { PERSON } from '../packages/agent-host/src/kernel/address.js'
import { MailPerson } from '../packages/agent-host/src/mail/person.js'

/**
 * The mock mailbox (`MailMock`, what `?mock=1`, `?demo` and the UI's e2e run on) answers as the host's `MailPerson` does (#2233). The mock once set a mark
 * on a reply that the host did not: every e2e on the card passed on the mock and the card stayed on screen against the real host. The same script is played on
 * both and what the window reads after each step (the Inbox's two lists, and the mail each step acted on, opened) is compared whole, each id replaced by its
 * mail's words. The host's rules are tested in agent-host's mail/person.test.ts. The mock cannot import the host's rules (a platform package takes nothing
 * from agent-host), so it writes them again, and this test is what keeps the two from drifting: change one and it fails until the other follows.
 */

const A = at('a')
/** A note, then two questions, the first with choices */
const MAILS = [{ body: 'Fixed it.', needsReply: false }, { body: 'First?', needsReply: true, choices: ['x', 'y'] }, { body: 'Second?', needsReply: true }] as const

/** Which mail a step acts on: one of the seeded ones by its words, or the person's newest reply */
type Which = 'First?' | 'Second?' | 'mine'
type Step = { answer: Which; text: string; choice?: number } | { done: Which } | { read: Which }
type Driver = { asks(): Promise<void>; inbox(): Promise<{ waiting: MailItem[]; feed: MailItem[] }>; answer(id: string, text: string, choice?: number): Promise<void>; done(id: string): Promise<void>; read(id: string): Promise<MailItem> }

const stops: (() => void)[] = []
afterEach(() => {
  for (const s of stops.splice(0)) s()
})

/** A mail as the window reads it, with every id named by the words of its mail */
function look(m: MailItem, words: (id: string | null) => string | null) {
  return { body: m.body, from: m.sender.kind, to: m.to.kind, replyTo: words(m.replyTo), choice: m.choice, choices: m.choices, unread: m.unread, needsReply: m.needsReply, answered: m.answered, root: words(m.rootId ?? m.id), chainSize: m.chainSize }
}

function hostDriver(): Driver {
  const w = hostWorld()
  w.afterReady()
  stops.push(w.stop)
  const person = new MailPerson(w.mailbox, w.store.mailbox, { session: (id) => ({ name: id, state: 'idle' }) })
  return {
    async asks() {
      for (const m of MAILS) {
        w.clock.t += 10
        w.mailbox.send(A, { to: PERSON, text: m.body, needsReply: m.needsReply, ...('choices' in m ? { choices: m.choices } : {}) })
      }
    },
    inbox: async () => person.inbox(),
    async answer(id, text, choice) {
      w.clock.t += 10
      await person.answer(id, text, choice)
    },
    done: async (id) => person.done(id),
    read: async (id) => person.read(id).mail,
  }
}

function mockDriver(): Driver {
  const mock = new MailMock(new MockClock(() => Date.now()), () => {})
  const from = mockSessionParty('a', 'a')
  return {
    async asks() {
      for (const m of MAILS) mock.seed({ from, body: m.body, needsReply: m.needsReply, ...('choices' in m ? { choices: [...m.choices] } : {}) })
    },
    inbox: () => mock.mail.inbox(),
    answer: async (id, text, choice) => void (await mock.mail.answer(id, text, choice)),
    done: (id) => mock.mail.done(id),
    read: async (id) => (await mock.mail.read(id)).mail,
  }
}

/** One script: the three mails, then the steps; the Inbox and the mail acted on, read after each */
async function play(d: Driver, steps: readonly Step[]) {
  await d.asks()
  const all = async () => (await d.inbox()).feed
  const words = new Map((await all()).map((m) => [m.id, m.body]))
  const name = (id: string | null) => (id === null ? null : (words.get(id) ?? id))
  const idOf = async (which: Which) => {
    const feed = await all()
    for (const m of feed) words.set(m.id, m.body)
    return (which === 'mine' ? feed.find((m) => m.sender.kind === 'person') : feed.find((m) => m.body === which))!.id
  }
  const seen = async (acted?: string) => {
    const { waiting, feed } = await d.inbox()
    for (const m of feed) words.set(m.id, m.body)
    return { waiting: waiting.map((m) => look(m, name)), feed: feed.map((m) => look(m, name)), ...(acted ? { opened: look(await d.read(acted), name) } : {}) }
  }
  const out = [await seen()]
  for (const s of steps) {
    const id = await idOf('answer' in s ? s.answer : 'done' in s ? s.done : s.read)
    if ('answer' in s) await d.answer(id, s.text, s.choice)
    else if ('done' in s) await d.done(id)
    out.push(await seen(id))
  }
  return out
}

const SCRIPTS: Record<string, readonly Step[]> = {
  'the older answered by a pick, then the newer in words': [{ answer: 'First?', text: 'x', choice: 1 }, { answer: 'Second?', text: 'own words' }],
  'the newer answered first, then the older with none of its choices': [{ answer: 'Second?', text: 'later' }, { answer: 'First?', text: 'neither', choice: 0 }],
  'Done on one with the other still waiting, then the other answered': [{ done: 'First?' }, { answer: 'Second?', text: 'yes' }],
  'opened and read, then Done': [{ read: 'Second?' }, { done: 'Second?' }],
  'a word more on the person’s own reply': [{ answer: 'Second?', text: 'yes' }, { answer: 'mine', text: 'and one more thing' }],
}

describe('the mock mailbox and the host answer the same script the same way (#2233, design §8)', () => {
  it.each(Object.keys(SCRIPTS))('%s', async (name) => {
    const host = await play(hostDriver(), SCRIPTS[name]!)
    expect(await play(mockDriver(), SCRIPTS[name]!)).toEqual(host)
  })

  it('the host’s own marks, written out, so that a change that moves both together is still seen', async () => {
    const [start, picked] = await play(hostDriver(), [{ answer: 'First?', text: 'x', choice: 1 }])
    // Only the two questions wait, newest first; all three are unread
    expect(start!.waiting.map((m) => m.body)).toEqual(['Second?', 'First?'])
    expect(start!.feed.map((m) => [m.body, m.unread])).toEqual([['Second?', true], ['First?', true], ['Fixed it.', true]])
    // The pick is a reply that names its mail and its choice; the mail it answered is answered, read, and waits no more
    expect(picked!.feed[0]).toMatchObject({ body: 'x', from: 'person', to: 'session', replyTo: 'First?', choice: { n: 1, text: 'x' }, needsReply: false })
    expect(picked!.opened).toMatchObject({ body: 'First?', unread: false, needsReply: false, answered: true })
    expect(picked!.waiting.map((m) => m.body)).toEqual(['Second?'])
  })
})
