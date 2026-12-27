import type Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PERSON } from '../kernel/address.js'
import { DAY_MS } from '../kernel/time-constants.js'
import { at, hostWorld } from './host-mail.test-helpers.js'
import { MailPerson } from './person.js'

const A = at('a')
const B = at('b')

let stops: (() => void)[] = []
afterEach(() => {
  for (const s of stops) s()
  stops = []
})

function ready() {
  const w = hostWorld()
  w.afterReady()
  stops.push(w.stop)
  const person = new MailPerson(w.mail, w.store.mailbox, { session: (address) => (address === at('gone') ? undefined : { name: `name of ${address}`, state: 'idle' }) })
  const news: unknown[] = []
  w.mail.onChange((c) => news.push(person.changeEvent(c)))
  const send = (from: string, to: string, text: string, more: { needsReply?: boolean; choices?: string[] } = {}) => {
    w.clock.t += 10
    return w.mail.send(from, { to, text, needsReply: more.needsReply ?? true, ...(more.choices ? { choices: more.choices } : {}) }).id
  }
  return { ...w, person, news, send }
}
const dbOf = (w: ReturnType<typeof hostWorld>) => (w.store as unknown as { db: Database.Database }).db

describe('the Inbox', () => {
  it('waits on the person for the mail to them that needs their reply, newest first; Everything is every mail to or from them, and none between sessions', () => {
    const w = ready()
    const first = w.send(A, PERSON, 'Which branch?')
    const note = w.send(A, PERSON, 'Fixed it.', { needsReply: false })
    const second = w.send(B, PERSON, 'Merge it?')
    w.send(A, B, 'Between sessions')
    const inbox = w.person.inbox()
    expect(inbox.waiting.map((m) => m.id)).toEqual([second, first])
    expect(inbox.feed.map((m) => m.id)).toEqual([second, note, first])
    expect(inbox.feed.map((m) => [m.unread, m.needsReply, m.answered])).toEqual([[true, true, false], [true, false, false], [true, true, false]])
    expect(inbox.older).toBe(false)
  })

  it('leaves out a row an earlier build kept from the person or they dismissed, as the unread count does (review low)', () => {
    const w = ready()
    const kept = w.send(A, PERSON, 'Held by policy', { needsReply: true })
    const dismissed = w.send(B, PERSON, 'Dismissed', { needsReply: true })
    const shown = w.send(A, PERSON, 'Plain', { needsReply: true })
    dbOf(w).prepare(`UPDATE mail_recipients SET held = 'policy' WHERE message_id = ? AND recipient = ?`).run(kept, PERSON)
    dbOf(w).prepare(`UPDATE mail_recipients SET held = 'dismissed' WHERE message_id = ? AND recipient = ?`).run(dismissed, PERSON)
    const box = w.person.inbox()
    expect(box.waiting.map((m) => m.id)).toEqual([shown])
    expect(box.feed.map((m) => m.id)).toEqual([shown])
  })

  it('pages Everything 50 at a time, from the mail before the last one shown', () => {
    const w = ready()
    const ids = Array.from({ length: 52 }, (_, i) => w.send(A, PERSON, `m${i}`, { needsReply: false }))
    const page = w.person.inbox()
    expect(page.feed).toHaveLength(50)
    expect(page.older).toBe(true)
    const next = w.person.inbox(page.feed.at(-1)?.id)
    expect(next.feed.map((m) => m.id)).toEqual([ids[1], ids[0]])
    expect(next.older).toBe(false)
  })

  it('says on each mail the first line of its chain’s first mail, though that mail is on a page not loaded (#3043)', () => {
    const w = ready()
    const asked = w.send(A, PERSON, '\n## Which **branch**?\n\n- main\n- release')
    for (let i = 0; i < 50; i++) w.send(B, PERSON, `m${i}`, { needsReply: false })
    w.clock.t += 10
    const answer = w.mail.reply(PERSON, { mailId: asked, kind: 'answer', text: 'main' }).message.id
    const { feed } = w.person.inbox()
    expect(feed.map((m) => m.id)).not.toContain(asked)
    expect(feed[0]).toMatchObject({ id: answer, body: 'main', chainFirst: 'Which branch?' })
    expect(feed[1]).toMatchObject({ body: 'm49', chainFirst: 'm49' })
  })

  it('takes the first line from the first mail the person is shown, not from one kept from them (#3043)', () => {
    const w = ready()
    const kept = w.send(A, PERSON, 'Held by policy')
    w.clock.t += 10
    w.mail.reply(A, { mailId: kept, kind: 'note', text: 'Which branch?' })
    dbOf(w).prepare(`UPDATE mail_recipients SET held = 'policy' WHERE message_id = ? AND recipient = ?`).run(kept, PERSON)
    expect(w.person.inbox().feed.map((m) => m.chainFirst)).toEqual(['Which branch?'])
  })

  it('leaves the files the person attached out of the first line, and an agent’s own words as they are (#3043)', () => {
    const w = ready()
    const path = '/data/attachments/s1/1-a.png'
    w.send(PERSON, A, `@${path}`)
    w.send(PERSON, B, `Like this\n\n@${path}`)
    w.send(A, PERSON, `@${path}`, { needsReply: false })
    expect(w.person.inbox().feed.map((m) => m.chainFirst)).toEqual([`@${path}`, 'Like this', ''])
  })
})

describe('a mail opened', () => {
  it('shows the mail it answers and its replies, oldest first, and its whole chain, which is read for the person, as every window hears once (#2817)', () => {
    const w = ready()
    const asked = w.send(PERSON, A, 'Port the lexer.')
    w.clock.t += 10
    const report = w.mail.reply(A, { mailId: asked, kind: 'answer', text: 'Ported. Merge it?' }).message.id
    w.clock.t += 10
    const later = w.mail.reply(A, { mailId: asked, kind: 'note', text: 'Tests pass too.' }).message.id
    w.news.length = 0
    const opened = w.person.read(report)
    expect(opened.answers?.id).toBe(asked)
    expect(opened.mail).toMatchObject({ id: report, unread: false })
    expect(w.person.read(asked).replies.map((r) => r.id)).toEqual([report, later])
    expect(w.news).toEqual([{ type: 'mail_changed', toPerson: true }])
    expect(opened.chain.map((m) => m.id)).toEqual([asked, report, later])
    expect(w.person.inbox().feed.find((m) => m.id === later)).toMatchObject({ unread: false, rootId: asked, chainSize: 3 })
  })

  it('shows a chain between two sessions whole, first to last, from any mail of it; another chain is not in it (#2817)', () => {
    const w = ready()
    const asked = w.send(B, A, 'Who owns the parser?')
    const chain = [asked]
    for (const [from, text] of [[A, 'Not me. Do you?'], [B, 'No. Ask the person?'], [A, 'Asking them now.']] as const) {
      w.clock.t += 10
      chain.push(w.mail.reply(from, { mailId: chain.at(-1)!, kind: 'note', text }).message.id)
    }
    const other = w.send(B, PERSON, 'Unrelated.', { needsReply: false })
    for (const id of chain) expect(w.person.read(id).chain.map((m) => m.id)).toEqual(chain)
    expect(w.person.read(chain[2]!).mail).toMatchObject({ rootId: asked, chainSize: 4 })
    expect(w.person.read(other).chain.map((m) => m.id)).toEqual([other])
  })

  it('reads a thread once for all its mails, in the Inbox and opened', () => {
    const w = ready()
    const asked = w.send(PERSON, A, 'Port the lexer.')
    const chain = [asked, ...Array.from({ length: 12 }, (_, n) => w.mail.reply(n % 2 ? PERSON : A, { mailId: asked, kind: 'note', text: `note ${n}` }).message.id)]
    const threads = vi.spyOn(w.store.mailbox.messages, 'chainOf')
    const single = vi.spyOn(w.store.mailbox.messages, 'recipient')
    expect(w.person.inbox().feed.map((m) => m.chainSize)).toEqual(chain.map(() => 13))
    expect(threads).toHaveBeenCalledTimes(1)
    expect(single.mock.calls.length).toBeLessThanOrEqual(chain.length + 1)
    threads.mockClear()
    expect(w.person.read(asked).chain).toHaveLength(13)
    expect(threads).toHaveBeenCalledTimes(1)
  })

  it('that is not there is refused in the sentence the agent reads for it', () => {
    const w = ready()
    expect(() => w.person.read('hub-aaaaaaaa.m_gone')).toThrow('refused unknown_message')
  })
})

describe('the news of a mail that changed', () => {
  it('names the chain of a mail between agents, new, answered or settled, and none when the person is a side of it (#3164)', () => {
    const w = ready()
    const newsOf = (act: () => void) => {
      w.news.length = 0
      act()
      return w.news.map((e) => (e as { chain?: string }).chain)
    }
    let asked = ''
    const chains = newsOf(() => (asked = w.send(A, B, 'Which port?')))
    expect(chains).toEqual([asked])
    const later = newsOf(() => w.mail.reply(B, { mailId: asked, kind: 'answer', text: '8080' }))
    expect(new Set(later)).toEqual(new Set([asked]))
    const settled = w.send(A, B, 'And the host?')
    const told = newsOf(() => w.mail.handled(B, settled))
    expect(told).toContain(settled)
    expect(told).not.toContain(undefined)
    let own = ''
    expect(newsOf(() => (own = w.send(PERSON, A, 'Port the lexer.')))).toEqual([undefined])
    expect(newsOf(() => w.mail.handled(A, own))).toEqual([undefined])
    expect(newsOf(() => w.send(A, PERSON, 'Merge it?'))).toEqual([undefined])
  })

  it('comes for a mail the person sent that a handoff gives to another session, and names no chain, so every row is read again (#3164)', () => {
    const w = ready()
    const own = w.send(PERSON, A, 'Port the lexer.')
    w.news.length = 0
    w.mail.handoffs.handOver(A, B, 'all')
    expect(w.person.inbox().feed.find((m) => m.id === own)?.to.address).toBe(B)
    expect(w.news).toContainEqual({ type: 'mail_changed', toPerson: false })
  })

  const sweepOneByOne = (w: ReturnType<typeof ready>) => w.store.mailbox.messages.sweep(w.clock.t + 181 * DAY_MS, { batch: 1 })

  it('comes for what a clean-up removed before it failed (#3164)', async () => {
    const w = ready()
    const [, kept] = ['one', 'two'].map((text) => w.send(A, B, text))
    dbOf(w).exec(`CREATE TRIGGER keep BEFORE DELETE ON mail WHEN OLD.id = '${kept}' BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
    w.news.length = 0
    await expect(sweepOneByOne(w)).rejects.toThrow('disk full')
    expect(w.news).toEqual([{ type: 'mail_changed', toPerson: true }])
  })

  it.each([
    ['old mail is cleaned up', sweepOneByOne],
    ['the mail of a deleted session is removed', (w: ReturnType<typeof ready>): Promise<unknown> => {
      w.store.mailbox.messages.purgeParty(B)
      return Promise.resolve()
    }],
  ])('comes once, and names no chain, when %s, and not when there was nothing to remove (#3164)', async (_, cleanUp) => {
    const w = ready()
    for (const text of ['one', 'two', 'three']) w.send(A, B, text)
    w.news.length = 0
    await cleanUp(w)
    expect(w.news).toEqual([{ type: 'mail_changed', toPerson: true }])
    await cleanUp(w)
    expect(w.news).toHaveLength(1)
  })
})

describe('a mail peeked at, as a conversation shows it (#2985)', () => {
  it('gives its parties, kind, choices, time and whole body, and reads nothing for the person', () => {
    const w = ready()
    const asked = w.send(A, PERSON, 'Target main or dev?\n\nThe tests pass on both.', { choices: ['main', 'dev'] })
    w.clock.t += 10
    const answer = w.mail.reply(PERSON, { mailId: asked, kind: 'answer', text: 'main', choice: 1 }).message.id
    w.clock.t += 10
    const note = w.mail.reply(A, { mailId: answer, kind: 'note', text: 'Merging.' }).message.id
    w.news.length = 0
    expect(w.person.peek(asked).mail).toMatchObject({
      id: asked, kind: 'ask', sender: { address: A }, to: { address: PERSON }, body: 'Target main or dev?\n\nThe tests pass on both.', choices: ['main', 'dev'], createdAt: expect.any(Number), unread: true,
    })
    expect(w.person.peek(answer).mail).toMatchObject({ kind: 'answer', choice: { n: 1, text: 'main' }, replyTo: asked })
    expect(w.person.peek(note).mail).toMatchObject({ kind: 'note' })
    expect(w.news).toEqual([])
    expect(w.person.inbox().feed.find((m) => m.id === asked)).toMatchObject({ unread: true, kind: 'ask' })
  })

  it('that is not kept is refused as unknown, as a read is', () => {
    expect(() => ready().person.peek('hub-aaaaaaaa.m_gone')).toThrow('refused unknown_message')
  })
})

describe("the person's reply", () => {
  it('goes to the session, takes the mail off Waiting on you as answered, and reads it; it asks for no reply', async () => {
    const w = ready()
    const asked = w.send(A, PERSON, 'Which branch?')
    const { id } = await w.person.answer(asked, 'main')
    const reply = w.store.mailbox.messages.message(id)
    expect(reply).toMatchObject({ sender: PERSON, replyTo: asked, needsReply: false })
    expect(w.store.mailbox.messages.recipients(id).map((r) => r.recipient)).toEqual([A])
    const inbox = w.person.inbox()
    expect(inbox.waiting).toEqual([])
    expect(inbox.feed.find((m) => m.id === asked)).toMatchObject({ unread: false, needsReply: false, answered: true })
  })

  it('picks a choice by its number; one refused is worded as the agent reads it, and nothing is written', async () => {
    const w = ready()
    const asked = w.send(A, PERSON, 'Which?', { choices: ['main', 'dev'] })
    await expect(w.person.answer(asked, 'dev', 7)).rejects.toThrow('refused choice_needed')
    expect(w.store.mailbox.messages.repliesTo(asked)).toEqual([])
    expect(w.person.inbox().waiting.map((m) => m.id)).toEqual([asked])
    const { id } = await w.person.answer(asked, 'dev', 2)
    expect(w.person.read(asked).replies).toMatchObject([{ id, choice: { n: 2, text: 'dev' } }])
  })

  it('a choice picked in a second window after the mail was answered or closed says so to the person, in no word meant for agents (#3021)', async () => {
    const w = ready()
    const ask = (text: string) => w.send(A, PERSON, text, { choices: ['main', 'dev'] })
    const answered = ask('Which?')
    const { id } = await w.person.answer(answered, 'main', 1)
    await expect(w.person.answer(answered, 'dev', 2)).rejects.toMatchObject({ message: 'This mail was already answered, so your choice was not sent.', code: 'refused' })
    const withdrawn = ask('Still which?')
    w.mail.handled(A, withdrawn)
    const done = ask('And here?')
    w.person.done(done)
    for (const closed of [withdrawn, done]) await expect(w.person.answer(closed, 'dev', 2)).rejects.toThrow('This mail no longer needs an answer, so your choice was not sent.')
    expect([answered, withdrawn, done].flatMap((m) => w.store.mailbox.messages.repliesTo(m).map((r) => r.id))).toEqual([id])
    const words = await w.person.answer(answered, 'and tag it')
    expect(w.store.mailbox.messages.message(words.id)).toMatchObject({ body: 'and tag it', replyTo: answered })
  })
})

describe('Done on one mail', () => {
  it('takes it off Waiting on you without a reply, tells the session that asked, and reads it; the other mail it waits on stays', () => {
    const w = ready()
    const asked = w.send(A, PERSON, 'Merge it?')
    const again = w.send(A, PERSON, 'And tag it?')
    w.person.done(asked)
    expect(w.store.mailbox.messages.recipient(asked, PERSON)).toMatchObject({ settled: 'done', answerId: null })
    expect(w.person.inbox().waiting.map((m) => m.id)).toEqual([again])
    expect(w.person.inbox().feed.find((m) => m.id === asked)).toMatchObject({ unread: false, needsReply: false, answered: false })
    expect(w.store.mailbox.messages.search({ party: A }).some((m) => m.body === `handled-without-reply ${asked} by person`)).toBe(true)
  })

  it('on mail that waits on nobody changes nothing; on mail that is not the person’s it is refused in the agent’s sentence', () => {
    const w = ready()
    const note = w.send(A, PERSON, 'Fixed it.', { needsReply: false })
    w.person.done(note)
    expect(w.store.mailbox.messages.recipient(note, PERSON)?.settled).toBeNull()
    const between = w.send(A, B, 'Between sessions')
    expect(() => w.person.done(between)).toThrow('refused not_yours')
  })
})
