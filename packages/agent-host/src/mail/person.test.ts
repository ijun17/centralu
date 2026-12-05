/**
 * The person's side of the mailbox (design §8, docs/plans/mailbox.md §12.3 B) over the host's own wiring (`hostMail`): one mail at a time,
 * its marks the mail's own, the person's reply and Done on one mail, and the work Tasks lists as the store counts it.
 */
import type Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { PERSON } from './address.js'
import { HIDDEN_HOLDS, type NewMail } from '../dev-services/store/mailbox.js'
import { at, hostWorld } from './host-mail.test-helpers.js'
import { MailPerson } from './person.js'

const A = at('a')
const B = at('b')

let stops: (() => void)[] = []
afterEach(() => {
  for (const s of stops) s()
  stops = []
})

/** A ready host with the person's side as `main.ts` builds it, and the `mail_changed` news it gave the windows */
function ready() {
  const w = hostWorld()
  w.afterReady()
  stops.push(w.stop)
  const person = new MailPerson(w.mail, w.store.mailbox, { session: (id) => (id === 'gone' ? undefined : { name: id, state: 'idle' }) })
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

  it('leaves out a row an earlier build kept from the person or they dismissed, as Tasks and the unread count do (review low)', () => {
    const w = ready()
    const kept = w.send(A, PERSON, 'Held by policy', { needsReply: true })
    const dismissed = w.send(B, PERSON, 'Dismissed', { needsReply: true })
    const shown = w.send(A, PERSON, 'Plain', { needsReply: true })
    dbOf(w).prepare(`UPDATE mail_recipients SET held = 'policy' WHERE message_id = ? AND recipient = ?`).run(kept, PERSON)
    dbOf(w).prepare(`UPDATE mail_recipients SET held = 'dismissed' WHERE message_id = ? AND recipient = ?`).run(dismissed, PERSON)
    const box = w.person.inbox()
    expect(box.waiting.map((m) => m.id)).toEqual([shown])
    expect(box.feed.map((m) => m.id)).toEqual([shown])
    expect(w.person.tasks().tasks.filter((t) => t.assignee.address === PERSON).map((t) => t.id)).toEqual([shown])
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
})

describe('a mail opened', () => {
  it('shows the mail it answers and its replies, oldest first, and is read for the person, which every window hears', () => {
    const w = ready()
    const asked = w.send(PERSON, A, 'Port the lexer.')
    w.clock.t += 10
    const report = w.mail.reply(A, { mailId: asked, text: 'Ported. Merge it?' }).message.id
    w.clock.t += 10
    const later = w.mail.reply(A, { mailId: asked, text: 'Tests pass too.' }).message.id
    w.news.length = 0
    const opened = w.person.read(report)
    expect(opened.answers?.id).toBe(asked)
    expect(opened.mail).toMatchObject({ id: report, unread: false })
    expect(w.person.read(asked).replies.map((r) => r.id)).toEqual([report, later])
    expect(w.news).toEqual([{ type: 'mail_changed', toPerson: true }])
    expect(w.person.inbox().feed.find((m) => m.id === later)?.unread).toBe(true)
  })

  it('that is not there is refused in the sentence the agent reads for it', () => {
    const w = ready()
    expect(() => w.person.read('hub-aaaaaaaa.m_gone')).toThrow('refused unknown_message')
  })
})

describe("the person's reply", () => {
  it('goes to the session, takes the mail off Waiting on you as answered, and reads it; it asks for no reply', async () => {
    const w = ready()
    const asked = w.send(A, PERSON, 'Which branch?')
    const { id } = await w.person.answer(asked, 'main')
    const reply = w.store.mailbox.message(id)
    expect(reply).toMatchObject({ sender: PERSON, replyTo: asked, needsReply: false })
    expect(w.store.mailbox.recipients(id).map((r) => r.recipient)).toEqual([A])
    const inbox = w.person.inbox()
    expect(inbox.waiting).toEqual([])
    expect(inbox.feed.find((m) => m.id === asked)).toMatchObject({ unread: false, needsReply: false, answered: true })
  })

  it('picks a choice by its number; one refused is worded as the agent reads it, and nothing is written', async () => {
    const w = ready()
    const asked = w.send(A, PERSON, 'Which?', { choices: ['main', 'dev'] })
    await expect(w.person.answer(asked, 'dev', 7)).rejects.toThrow('refused choice_needed')
    expect(w.store.mailbox.repliesTo(asked)).toEqual([])
    expect(w.person.inbox().waiting.map((m) => m.id)).toEqual([asked])
    const { id } = await w.person.answer(asked, 'dev', 2)
    expect(w.person.read(asked).replies).toMatchObject([{ id, choice: { n: 2, text: 'dev' } }])
  })
})

describe('Done on one mail', () => {
  it('takes it off Waiting on you without a reply, tells the session that asked, and reads it; the other mail it waits on stays', () => {
    const w = ready()
    const asked = w.send(A, PERSON, 'Merge it?')
    const again = w.send(A, PERSON, 'And tag it?')
    w.person.done(asked)
    expect(w.store.mailbox.recipient(asked, PERSON)).toMatchObject({ settled: 'done', answerId: null })
    expect(w.person.inbox().waiting.map((m) => m.id)).toEqual([again])
    expect(w.person.inbox().feed.find((m) => m.id === asked)).toMatchObject({ unread: false, needsReply: false, answered: false })
    expect(w.store.mailbox.search({ party: A }).some((m) => m.body === `handled-without-reply ${asked} by person`)).toBe(true)
  })

  it('on mail that waits on nobody changes nothing; on mail that is not the person’s it is refused in the agent’s sentence', () => {
    const w = ready()
    const note = w.send(A, PERSON, 'Fixed it.', { needsReply: false })
    w.person.done(note)
    expect(w.store.mailbox.recipient(note, PERSON)?.settled).toBeNull()
    const between = w.send(A, B, 'Between sessions')
    expect(() => w.person.done(between)).toThrow('refused not_yours')
  })
})

describe('Tasks', () => {
  it('OPEN_ROW (the store) and taskState (tasks()) agree on what is not done, row by row, across every branch of either', () => {
    const w = ready()
    const set = (id: string, to: string, columns: string, ...values: unknown[]) =>
      dbOf(w).prepare(`UPDATE mail_recipients SET ${columns} WHERE message_id = ? AND recipient = ?`).run(...values, id, to)
    const ask = (from: string, to: string) => w.send(from, to, `Ask ${w.clock.t}`)
    // Work a session was given as a task by an earlier build: the mailbox writes none now
    let n = 0
    const task = (from: string, to: string) => {
      w.clock.t += 10
      const m: NewMail = {
        id: `hub-aaaaaaaa.m_task${++n}`, sender: from, senderProject: null, kind: 'task', body: `Task ${n}`, needsReply: true, replyTo: null, causeId: null, depth: 0,
        urgent: false, facts: {}, choices: null, subject: null, dedupeKey: null, origin: 'mail', legacyThread: null, createdAt: w.clock.t,
      }
      return w.store.mailbox.insert(m, [{ recipient: to, dueAt: w.clock.t }]).id
    }
    const rows = new Map<string, [string, string]>()
    rows.set('a session asks the person', [ask(A, PERSON), PERSON])
    rows.set('a session asks a session', [ask(A, B), B])
    rows.set('a session tasks a session', [task(A, B), B])
    const answered = ask(A, B)
    w.store.mailbox.settle(answered, B, 'answered', w.clock.t)
    rows.set('settled answered', [answered, B])
    const done = ask(A, PERSON)
    w.person.done(done)
    rows.set('the person’s Done', [done, PERSON])
    const legacy = ask(A, PERSON)
    set(legacy, PERSON, `settled = 'legacy'`)
    rows.set('legacy question to the person, unanswered', [legacy, PERSON])
    const legacyAnswered = ask(A, PERSON)
    set(legacyAnswered, PERSON, `settled = 'legacy', answer_id = ?`, 'hub-aaaaaaaa.m_x')
    rows.set('legacy question to the person, answered', [legacyAnswered, PERSON])
    const legacySession = ask(A, B)
    set(legacySession, B, `settled = 'legacy'`)
    rows.set('legacy question to a session', [legacySession, B])
    const reported = task(PERSON, B)
    set(reported, B, `settled = 'reported', settled_at = ?`, w.clock.t)
    rows.set('a task reported', [reported, B])
    const dismissed = ask(A, B)
    set(dismissed, B, `held = 'dismissed'`)
    rows.set('dismissed', [dismissed, B])
    for (const why of HIDDEN_HOLDS) {
      const hidden = ask(A, PERSON)
      set(hidden, PERSON, 'held = ?', why)
      rows.set(`to the person, held ${why} (hidden)`, [hidden, PERSON])
      const toSession = ask(A, B)
      set(toSession, B, 'held = ?', why)
      rows.set(`to a session, held ${why}`, [toSession, B])
    }
    const uncertain = ask(A, PERSON)
    set(uncertain, PERSON, `held = 'uncertain'`)
    rows.set('to the person, held uncertain (shown)', [uncertain, PERSON])
    const released = task(A, B)
    set(released, B, 'released_at = ?', w.clock.t)
    rows.set('released by a stop', [released, B])

    const listed = w.person.tasks().tasks
    const open = new Set(w.store.mailbox.newestWork(0, 1_000).map((m) => m.id))
    const sides = [...rows].map(([name, [id, to]]) => {
      const row = listed.find((t) => t.id === id && t.assignee.address === to)
      return { name, taskState: row !== undefined && row.state !== 'done', openRow: open.has(id) }
    })
    expect(sides.filter((s) => s.taskState !== s.openRow)).toEqual([])
    // Both sides are swept, not one: some rows are not done, some are, and the totals agree
    expect(sides.filter((s) => s.openRow).length).toBeGreaterThan(5)
    expect(sides.filter((s) => !s.openRow).length).toBeGreaterThan(5)
    expect(w.store.mailbox.openWorkRows(1_000).total).toBe(sides.filter((s) => s.openRow).length)
  })
})
