/**
 * `MailStore`, the v65 tables' queries (docs/plans/mailbox.md §5, §6, M1). Nothing reads them yet; these tests
 * hold the semantics the message service (M2) is built on.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { Store } from './store.js'
import { MailConflict, MailTargetMissing, type MailFacts, type MailRow, type MailStore, type NewMail, type NewRecipient } from './store/mailbox.js'
import { DAY_MS } from '../kernel/time-constants.js'

const NOW = 1_800_000_000_000
const A = 'session:h1/a'
const B = 'session:h1/b'
const C = 'session:h1/c'
const ORC = 'session:h1/orc'

afterEach(() => {
  vi.restoreAllMocks()
})

let n = 0
function mail(over: Partial<NewMail> & { sender: string }): NewMail {
  n += 1
  return {
    id: `h1.m_${String(n).padStart(4, '0')}`,
    senderProject: null,
    kind: 'message',
    needsReply: false,
    replyTo: null,
    causeId: null,
    depth: 0,
    urgent: false,
    body: `body ${n}`,
    facts: {},
    choices: null,
    subject: null,
    dedupeKey: null,
    origin: 'mail',
    legacyThread: null,
    createdAt: NOW + n,
    ...over,
  }
}
function must<T>(x: T | undefined): T {
  if (x === undefined) throw new Error('missing')
  return x
}
const to = (recipient: string, over: Partial<NewRecipient> = {}): NewRecipient => ({ recipient, dueAt: NOW, ...over })

function world(): { store: Store; box: MailStore; send: (over: Partial<NewMail> & { sender: string }, ...recipients: (string | NewRecipient)[]) => string; db: Database.Database } {
  const store = new Store()
  const box = store.mailbox
  const send = (over: Partial<NewMail> & { sender: string }, ...recipients: (string | NewRecipient)[]) =>
    box.messages.insert(
      mail(over),
      recipients.map((r) => (typeof r === 'string' ? to(r) : r)),
    ).id
  return { store, box, send, db: (store as unknown as { db: Database.Database }).db }
}

describe('writing and the chain', () => {
  it('the root is the reply target’s root', () => {
    const { box, send } = world()
    const first = send({ sender: A, needsReply: true }, B)
    const second = send({ sender: B, replyTo: first }, A)
    const third = send({ sender: A, replyTo: second }, B)
    expect([first, second, third].map((id) => box.messages.message(id)?.rootId)).toEqual([first, first, first])
    expect(() => box.messages.insert(mail({ sender: A, replyTo: 'h1.m_missing' }), [to(B)])).toThrow(MailTargetMissing)
    const forwarded = box.messages.insert(mail({ sender: A, replyTo: 'h2.m_elsewhere', rootId: 'h2.m_root' }), [to(B)])
    expect(box.messages.message(forwarded.id)).toMatchObject({ replyTo: 'h2.m_elsewhere', rootId: 'h2.m_root' })
  })

  it('in any reply tree, each root is the first message of the chain, and the chain reaches it', () => {
    // Seeded random trees: a failing seed can be run again
    for (let seed = 1; seed <= 25; seed++) {
      let s = seed
      const random = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648)
      const { box, send } = world()
      const ids: string[] = []
      for (let i = 0; i < 30; i++) {
        const target = ids.length > 0 && random() < 0.7 ? ids[Math.floor(random() * ids.length)] : null
        ids.push(send({ sender: random() < 0.5 ? A : B, replyTo: target }, random() < 0.5 ? A : C))
      }
      for (const id of ids) {
        const chain: MailRow[] = []
        for (let m = box.messages.message(id); m?.replyTo && chain.length < 100; ) {
          m = box.messages.message(m.replyTo)
          if (m) chain.push(m)
        }
        const top = chain.at(-1) ?? box.messages.message(id)
        expect(top?.replyTo, `seed ${seed}`).toBeNull()
        expect(box.messages.message(id)?.rootId, `seed ${seed}`).toBe(top?.id)
        expect(new Set(chain.map((m) => m.rootId)), `seed ${seed}`).toEqual(new Set(chain.length ? [top?.id] : []))
      }
    }
  })

  it('dedupe is unique per sender and a repeat returns the stored row', () => {
    const { box } = world()
    const first = box.messages.insert(mail({ sender: 'centralu', dedupeKey: 'report:x:1', body: 'first' }), [to(A)])
    const other = box.messages.insert(mail({ sender: A, dedupeKey: 'report:x:1', body: 'other sender' }), [to(B)])
    const again = box.messages.insert(mail({ sender: 'centralu', dedupeKey: 'report:x:1', body: 'second' }), [to(C)])
    expect(first.duplicate).toBe(false)
    expect(other).toMatchObject({ duplicate: false, body: 'other sender' })
    expect(again).toMatchObject({ duplicate: true, id: first.id, body: 'first' })
    expect(box.messages.recipients(first.id).map((r) => r.recipient)).toEqual([A])
    // No key: never a duplicate
    expect(box.messages.insert(mail({ sender: A }), [to(B)]).duplicate).toBe(false)
    expect(box.messages.insert(mail({ sender: A }), [to(B)]).duplicate).toBe(false)
  })

  it('reads a kind, a settled word or a release reason it does not know as a default, and facts that do not read as empty, key by key, logged once', () => {
    const { box, send, db } = world()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const a = send({ sender: A }, B)
    const b = send({ sender: A }, B)
    db.prepare(`UPDATE mail SET kind = 'proposal', facts = '{"outcome":"exploded","quiet":true}' WHERE id = ?`).run(a)
    db.prepare(`UPDATE mail SET facts = 'not json' WHERE id = ?`).run(b)
    db.prepare(`UPDATE mail_recipients SET settled = 'archived', released_why = 'bored', released_at = 1 WHERE message_id = ?`).run(a)
    expect(box.messages.message(a)).toMatchObject({ kind: 'notice', facts: { quiet: true } })
    expect(box.messages.message(a)?.facts.outcome).toBeUndefined()
    expect(box.messages.message(b)?.facts).toEqual({})
    expect(box.messages.message(b)?.facts).toEqual({})
    expect(box.messages.recipient(a, B)).toMatchObject({ settled: 'done', releasedWhy: null })
    expect(warn).toHaveBeenCalledTimes(1)
    // A key a newer build added is kept
    db.prepare(`UPDATE mail SET facts = '{"quiet":true,"newer":{"x":1}}' WHERE id = ?`).run(b)
    expect(box.messages.message(b)?.facts).toEqual({ quiet: true, newer: { x: 1 } })
  })
})

describe('reading', () => {
  it('feedOf lists to and from an address newest first', () => {
    const { box, send } = world()
    const root = send({ sender: A }, B)
    const r1 = send({ sender: B, replyTo: root }, A)
    const r2 = send({ sender: A, replyTo: r1 }, B)
    const other = send({ sender: C }, B)
    expect(box.messages.feedOf(A, { limit: 10 }).map((m) => m.id)).toEqual([r2, r1, root])
    expect(box.messages.feedOf(B, { limit: 2, before: other }).map((m) => m.id)).toEqual([r2, r1])
  })
})

describe('delivery', () => {
  // A withdrawn mail is still delivered: withdrawing takes only its needs-reply mark down (design §5.4)
  it('pendingFor lists what may be delivered, oldest first, withdrawn too; due, held, read and released rows are not', () => {
    const { box, send } = world()
    const ids = [send({ sender: A }, B), send({ sender: A }, to(B, { dueAt: NOW + 1000 })), send({ sender: A }, to(B, { held: 'policy' })), send({ sender: A }, B), send({ sender: A, needsReply: true }, B), send({ sender: A, needsReply: true }, B)]
    box.delivery.markRead(B, [ids[3] ?? ''], NOW)
    box.replies.settle(ids[4] ?? '', B, 'withdrawn', NOW)
    box.replies.markReleased(ids[5] ?? '', B, NOW, 'error')
    expect(box.delivery.pendingFor(B, NOW).map((p) => p.message.id)).toEqual([ids[0], ids[4]])
    expect(box.delivery.pendingFor(B, NOW + 1000).map((p) => p.message.id)).toEqual([ids[0], ids[1], ids[4]])
    expect(box.delivery.dueRecipients()).toEqual([B])

    box.delivery.markAttempt(B, [ids[0] ?? ''], NOW)
    expect(box.delivery.interrupted().map((r) => r.messageId)).toEqual([ids[0]])
    box.delivery.markDelivered(B, [ids[0] ?? ''], NOW, 7)
    expect(box.messages.recipient(ids[0] ?? '', B)).toMatchObject({ deliveredAt: NOW, turnSeq: 7, attempts: 1 })
    expect(box.delivery.pendingFor(B, NOW).map((p) => p.message.id)).toEqual([ids[4]])
    expect(box.delivery.pendingFor(B, NOW, true).map((p) => p.message.id)).toEqual([ids[0], ids[4]])
    expect(box.delivery.undeliver(B, [ids[0] ?? ''], NOW)).toEqual([ids[0]])
    expect(box.messages.recipient(ids[0] ?? '', B)).toMatchObject({ deliveredAt: null, turnSeq: null })
  })

  it('a failed try is due again with its error, and a try taken back counts for nothing', () => {
    const { box, send } = world()
    const id = send({ sender: A }, B)
    box.delivery.failedTry(B, [id], 'busy', NOW + 9)
    expect(box.messages.recipient(id, B)).toMatchObject({ lastError: 'busy', dueAt: NOW + 9 })
    box.delivery.markAttempt(B, [id], NOW)
    box.delivery.takeBack(B, [id])
    expect(box.messages.recipient(id, B)).toMatchObject({ attemptAt: null, attempts: 0 })
  })

  it('a task given again loses its mark whenever it stops waiting for that delivery: released, or moved with the role (#2369)', () => {
    const { box, send } = world()
    const givenAgain = (recipient: string, over: Partial<NewRecipient> = {}) => {
      const id = send({ sender: A, needsReply: true }, to(recipient, over))
      box.delivery.markDelivered(recipient, [id], NOW, 3)
      expect(box.delivery.undeliver(recipient, [id], NOW, { at: NOW + 1 })).toEqual([id])
      expect(box.messages.recipient(id, recipient)?.givenAgainAt).toBe(NOW + 1)
      return id
    }
    const stopped = givenAgain(B)
    expect(box.replies.markReleased(stopped, B, NOW + 2, 'error')).toBe(true)
    expect(box.messages.recipient(stopped, B)?.givenAgainAt).toBeNull()
    const NEW = 'session:h1/orc2'
    const role = givenAgain(ORC, { via: 'assistant' })
    expect(box.moves.moveRole(NEW)).toEqual([role])
    expect(box.messages.recipient(role, NEW)?.givenAgainAt).toBeNull()
  })
})

describe('settling and waiting', () => {
  it('only needsReply messages are watched and settled; a held answer keeps the row open until dropped', () => {
    const { box, send } = world()
    const plain = send({ sender: A }, B)
    const ask = send({ sender: A, needsReply: true }, B, C)
    expect(box.replies.settle(plain, B, 'done', NOW)).toBe(0)
    expect(box.replies.watchedFrom(A).map((r) => `${r.messageId}>${r.recipient}`)).toEqual([`${ask}>${B}`, `${ask}>${C}`])

    box.replies.answerHeld(ask, B, 'h1.m_answer')
    expect(box.messages.recipient(ask, B)).toMatchObject({ settled: null, answerId: 'h1.m_answer' })
    expect(box.replies.answerDropped('h1.m_answer')).toBe(1)
    expect(box.messages.recipient(ask, B)?.answerId).toBeNull()
    expect(box.replies.settle(ask, B, 'answered', NOW, 'h1.m_answer2')).toBe(1)
    expect(box.replies.settle(ask, B, 'done', NOW)).toBe(0)
    expect(box.messages.recipient(ask, B)).toMatchObject({ settled: 'answered', settledAt: NOW, answerId: 'h1.m_answer2' })
    expect(box.replies.settle(ask, 'all', 'withdrawn', NOW)).toBe(1)
    expect(box.replies.watchedFrom(A)).toEqual([])
  })

  it('markReleased writes once', () => {
    const { box, send } = world()
    const ask = send({ sender: A, needsReply: true }, B, C)
    expect(box.replies.markReleased(ask, B, NOW, 'waited')).toBe(true)
    expect(box.replies.markReleased(ask, B, NOW + 1, 'reminders')).toBe(false)
    expect(box.messages.recipient(ask, B)).toMatchObject({ releasedAt: NOW, releasedWhy: 'waited' })
  })
})

describe('guards and counts', () => {
  it('held rows are found by their index, not by a scan of the table (v66)', () => {
    const { db } = world()
    for (const where of [`r.held = 'policy'`, `r.held IS NOT NULL AND r.held NOT IN ('released', 'dismissed')`]) {
      const plan = db.prepare<[], { detail: string }>(`EXPLAIN QUERY PLAN SELECT r.message_id FROM mail_recipients r WHERE ${where}`).all()
      expect(plan.map((p) => p.detail).join(' ')).toContain('USING INDEX mail_recipients_held')
    }
  })

})

describe('handoff and trash', () => {
  it('moveRows lets the heir’s own row win', () => {
    const { box, send } = world()
    const shared = send({ sender: C, needsReply: true }, A, B)
    box.delivery.markDelivered(B, [shared], NOW, 4)
    box.delivery.markRead(B, [shared], NOW)
    const unread = send({ sender: C }, to(A, { held: 'loop' }))
    box.delivery.markDelivered(A, [unread], NOW, 2)
    const readAsk = send({ sender: C, needsReply: true }, A)
    box.delivery.markDelivered(A, [readAsk], NOW, 2)
    box.delivery.markRead(A, [readAsk], NOW)
    const readPlain = send({ sender: C }, A)
    box.delivery.markRead(A, [readPlain], NOW)
    const own = send({ sender: B, needsReply: true }, A)

    expect(box.moves.moveRows(A, B, 'all')).toEqual([shared, unread, readAsk])
    expect(box.messages.recipient(shared, B)).toMatchObject({ deliveredAt: NOW, readAt: NOW, turnSeq: 4 })
    expect(box.messages.recipient(shared, A)).toBeUndefined()
    expect(box.messages.recipient(unread, B)).toMatchObject({ deliveredAt: null, held: null, turnSeq: null, attempts: 0 })
    expect(box.messages.recipient(readAsk, B)).toMatchObject({ deliveredAt: NOW, readAt: NOW, turnSeq: null })
    expect(box.messages.recipient(readPlain, A)).toBeDefined()
    expect(box.messages.recipient(own, A)).toBeDefined()
  })

  it('moveRows renames the recipient in the facts of a message the person released, so it is never held again for the heir', () => {
    const { box, send, db } = world()
    const released = send({ sender: C, facts: { releasedTo: [A, ORC] } }, A)
    const other = send({ sender: C, facts: { releasedTo: [ORC] } }, A)
    expect(box.moves.moveRows(A, B, 'all')).toEqual([released, other])
    const facts = (id: string) => JSON.parse(db.prepare<[string], { facts: string }>(`SELECT facts FROM mail WHERE id = ?`).get(id)?.facts ?? '{}')
    expect(facts(released).releasedTo).toEqual([B, ORC])
    expect(facts(other).releasedTo).toEqual([ORC])
  })

  it('moveRows with a scope moves only mail from those recipients', () => {
    const { box, send } = world()
    const fromC = send({ sender: C, needsReply: true }, A)
    const fromOther = send({ sender: ORC, needsReply: true }, A)
    expect(box.moves.moveRows(A, B, { senders: [C] })).toEqual([fromC])
    expect(box.messages.recipient(fromOther, A)).toBeDefined()
  })

  it('moveRole delivers afresh even when read, its reminders counted again', () => {
    const { box, send, db } = world()
    const NEW = 'session:h1/orc2'
    const asked = send({ sender: A, needsReply: true }, to(ORC, { via: 'assistant' }))
    box.delivery.markDelivered(ORC, [asked], NOW, 3)
    box.delivery.markRead(ORC, [asked], NOW)
    db.prepare(`UPDATE mail_recipients SET reminded = 2, reminded_at = ? WHERE message_id = ?`).run(NOW, asked)
    const direct = send({ sender: A, needsReply: true }, ORC)
    const done = send({ sender: A, needsReply: true }, to(ORC, { via: 'assistant' }))
    box.delivery.markDelivered(ORC, [done], NOW, 3)
    box.replies.settle(done, ORC, 'answered', NOW)
    expect(box.moves.moveRole(NEW)).toEqual([asked])
    expect(box.messages.recipient(asked, NEW)).toMatchObject({ deliveredAt: null, readAt: null, attemptAt: null, turnSeq: null, attempts: 0, reminded: 0, remindedAt: null, via: 'assistant' })
    expect(box.messages.recipient(direct, ORC)).toBeDefined()
    expect(box.messages.recipient(done, ORC)).toBeDefined()
  })

  it('moveRole takes a row sent to the role under the Assistant’s new name too (#2133)', () => {
    const { box, send } = world()
    const NEW = 'session:h1/orc2'
    // A later build writes via 'assistant'; the row waits for the role, not for the session that held it
    const renamed = send({ sender: A, needsReply: true }, to(ORC, { via: 'assistant' }))
    expect(box.moves.moveRole(NEW)).toEqual([renamed])
    expect(box.messages.recipient(renamed, NEW)).toMatchObject({ via: 'assistant' })
  })

  it('purgeParty removes a party’s rows', () => {
    const { box, send } = world()
    const onlyA = send({ sender: B }, A)
    const both = send({ sender: B }, A, C)
    const fromA = send({ sender: A }, C)
    expect(box.messages.purgeParty(A)).toBe(2)
    expect(box.messages.message(onlyA)).toBeUndefined()
    expect(box.messages.recipients(both).map((r) => r.recipient)).toEqual([C])
    expect(box.messages.message(fromA)).toBeDefined()
  })
})

describe('retention (§6.4)', () => {
  it('sweep keeps what waits and drops the settled after 30 days', () => {
    const { box, send } = world()
    const at = NOW - 40 * DAY_MS
    const delivered = (id: string, who: string) => {
      box.delivery.markDelivered(who, [id], at, 1)
      box.delivery.markRead(who, [id], at)
      return id
    }
    const plain = delivered(send({ sender: A, createdAt: at }, B), B)
    const answered = delivered(send({ sender: A, needsReply: true, createdAt: at }, B), B)
    box.replies.settle(answered, B, 'answered', at)
    const open = delivered(send({ sender: A, needsReply: true, createdAt: at }, B), B)
    const undelivered = send({ sender: A, createdAt: at }, B)
    const held = send({ sender: A, createdAt: at }, to(B, { held: 'policy' }))
    const released = delivered(send({ sender: A, needsReply: true, createdAt: at }, B), B)
    box.replies.markReleased(released, B, at, 'waited')
    const recent = delivered(send({ sender: A, createdAt: NOW - DAY_MS }, B), B)
    const readNotice = delivered(send({ sender: 'centralu', kind: 'notice', createdAt: NOW - 20 * DAY_MS }, B), B)
    const unreadNotice = send({ sender: 'centralu', kind: 'notice', createdAt: NOW - 20 * DAY_MS }, to(B, { deliveredAt: NOW - 20 * DAY_MS }))
    const ancient = send({ sender: A, needsReply: true, createdAt: NOW - 181 * DAY_MS }, B)

    expect(box.messages.sweep(NOW, { batch: 2 })).toEqual({ messages: 5 })
    const kept = (id: string) => box.messages.message(id) !== undefined
    expect([plain, answered, released, readNotice, ancient].map(kept)).toEqual([false, false, false, false, false])
    expect([open, undelivered, held, recent, unreadNotice].map(kept)).toEqual([true, true, true, true, true])
    expect(box.messages.recipients(plain)).toEqual([])
    expect(box.messages.sweep(NOW)).toEqual({ messages: 0 })
  })
})

describe('what a store must not trust', () => {
  it('insert refuses a reply its own chain answers', () => {
    const { box } = world()
    // From another machine, a message can arrive before the one it answers (its root given)
    const x = box.messages.insert(mail({ sender: A, replyTo: 'h2.m_y', rootId: 'h2.m_root' }), [to(B)]).id
    expect(() => box.messages.insert(mail({ id: 'h2.m_y', sender: B, replyTo: x, rootId: 'h2.m_root' }), [to(A)])).toThrow(MailConflict)
    expect(() => box.messages.insert(mail({ id: 'h1.m_self', sender: B, replyTo: 'h1.m_self', rootId: 'h1.m_self' }), [to(A)])).toThrow(expect.objectContaining({ what: 'cycle' }))
  })

  it('insert refuses a taken id and a recipient listed twice with a typed error, writing nothing', () => {
    const { box, send } = world()
    const id = send({ sender: A, body: 'first' }, B)
    expect(() => box.messages.insert(mail({ id, sender: C, body: 'second' }), [to(A)])).toThrow(expect.objectContaining({ name: 'MailConflict', what: 'id', value: id }))
    expect(box.messages.message(id)?.body).toBe('first')
    const twice = mail({ sender: A })
    expect(() => box.messages.insert(twice, [to(B), to(C), to(B)])).toThrow(expect.objectContaining({ what: 'recipient', value: B }))
    expect(box.messages.message(twice.id)).toBeUndefined()
  })

  it('insert returns facts as stored and read back, not as given', () => {
    const { box } = world()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const given = { quiet: 'yes', reason: 'kept' } as unknown as MailFacts
    const stored = box.messages.insert(mail({ sender: A, facts: given }), [to(B)])
    expect(stored.facts).toEqual({ reason: 'kept' })
    expect(stored).toEqual({ ...must(box.messages.message(stored.id)), duplicate: false })
  })

  it('an unanswered element with a reason this build does not know keeps the element, its reason null', () => {
    const { box, send, db } = world()
    const id = send({ sender: 'centralu', kind: 'notice' }, A)
    db.prepare(`UPDATE mail SET facts = ? WHERE id = ?`).run(JSON.stringify({ unanswered: [{ id: 'x', recipient: B, why: 'moved' }, { id: 'y', recipient: C, why: 'waited' }] }), id)
    expect(box.messages.message(id)?.facts.unanswered).toEqual([
      { id: 'x', recipient: B, why: null },
      { id: 'y', recipient: C, why: 'waited' },
    ])
  })

  it('a clarifies that is not a message id is not a clarification', () => {
    const { box, send, db } = world()
    const id = send({ sender: A }, ORC)
    db.prepare(`UPDATE mail SET facts = '{"clarifies":null}' WHERE id = ?`).run(id)
    expect(box.messages.message(id)?.facts.clarifies).toBeUndefined()
  })

  it('feedOf before a message that is not stored lists nothing, not the first page', () => {
    const { box, send } = world()
    const root = send({ sender: A }, B)
    send({ sender: B, replyTo: root }, A)
    expect(box.messages.feedOf(A, { before: 'h1.m_gone', limit: 10 })).toEqual([])
  })

  it('the per-recipient reads use an index, not a scan of the tables', () => {
    const { box, send, db } = world()
    const prepare = db.prepare.bind(db)
    const used: { sql: string; args: unknown[] }[] = []
    vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      const stmt = prepare(sql)
      if (!/^\s*SELECT/i.test(sql)) return stmt
      return new Proxy(stmt, {
        get(target, key) {
          if (key === 'all' || key === 'get') {
            return (...args: unknown[]) => {
              used.push({ sql, args })
              return key === 'all' ? target.all(...args) : target.get(...args)
            }
          }
          const v: unknown = Reflect.get(target, key)
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
        },
      })
    })
    const id = send({ sender: A }, B)
    box.delivery.markDelivered(B, [id], NOW, 1)
    const reads: [string, () => unknown][] = [
      ['pendingFor', () => box.delivery.pendingFor(B, NOW, true)],
      ['feedOf', () => box.messages.feedOf(B, { limit: 10 })],
    ]
    for (const [name, read] of reads) {
      used.length = 0
      read()
      expect(used.length, name).toBeGreaterThan(0)
      for (const u of used) {
        const plan = prepare(`EXPLAIN QUERY PLAN ${u.sql}`)
          .all(...u.args)
          .map((p) => (p as { detail: string }).detail)
        expect(plan.filter((d) => /^SCAN (m|r|mail|mail_recipients)\b/.test(d)), `${name}: ${plan.join(' | ')}`).toEqual([])
      }
    }
  })
})

describe('what the message service reads (M2)', () => {
  it('unreadFor lists what a recipient may read and has not, delivered or not and withdrawn or not, and leaves out what is held out or read', () => {
    const { box, send } = world()
    const plain = send({ sender: A }, B)
    const delivered = send({ sender: C }, B)
    const read = send({ sender: A }, B)
    // Held by an earlier build
    send({ sender: A }, to(B, { held: 'policy' }))
    send({ sender: A }, to(B, { held: 'loop' }))
    const uncertain = send({ sender: A }, to(B, { held: 'uncertain' }))
    const withdrawn = send({ sender: A, needsReply: true }, B)
    const elsewhere = send({ sender: A }, C)
    box.delivery.markDelivered(B, [delivered], NOW, 1)
    box.delivery.markRead(B, [read], NOW)
    box.replies.settle(withdrawn, B, 'withdrawn', NOW)
    expect(box.delivery.unreadFor(B).map((p) => p.row.messageId)).toEqual([plain, delivered, uncertain, withdrawn])
    expect(box.delivery.unreadFor(B)[0]?.message.id).toBe(plain)
    expect(box.delivery.unreadFor(C).map((p) => p.row.messageId)).toEqual([elsewhere])
    expect(box.delivery.unreadFor('session:h1/nobody')).toEqual([])
  })

  it('movable lists what moveRows moves, and moves nothing', () => {
    const { box, send } = world()
    const watched = send({ sender: A, needsReply: true }, B)
    const unreadNote = send({ sender: C }, B)
    const readNote = send({ sender: A }, B)
    const settled = send({ sender: A, needsReply: true }, B)
    const own = send({ sender: C, needsReply: true }, B)
    box.delivery.markRead(B, [readNote], NOW)
    box.replies.settle(settled, B, 'done', NOW)
    box.delivery.markRead(B, [settled], NOW)
    // Watched and unsettled, or unread; not what is read and needs nothing, not what is settled and read, and not mail from the heir itself
    expect(box.moves.movable(B, ORC, 'all')).toEqual([watched, unreadNote, own])
    expect(box.moves.movable(B, C, 'all')).toEqual([watched])
    expect(box.moves.movable(B, ORC, { senders: [C] })).toEqual([unreadNote, own])
    expect(box.messages.recipient(watched, B)).toBeDefined()
    const preview = box.moves.movable(B, ORC, 'all')
    expect(box.moves.moveRows(B, ORC, 'all')).toEqual(preview)
  })

  it('deleteRows deletes the rows named and each message left with none, and no other', () => {
    const { box, send } = world()
    const both = send({ sender: A }, B, C)
    const only = send({ sender: A }, B)
    expect(box.messages.deleteRows([{ messageId: both, recipient: B }, { messageId: only, recipient: B }, { messageId: only, recipient: C }])).toBe(2)
    expect(box.messages.message(only)).toBeUndefined()
    expect(box.messages.message(both)).toBeDefined()
    expect(box.messages.recipients(both).map((r) => r.recipient)).toEqual([C])
  })

})

describe('a chain’s subject has a column of its own (v71, #2229)', () => {
  it('round-trips as stored, never in facts, and is null where none was given', () => {
    const { box, send, db } = world()
    const id = send({ sender: A, subject: 'Release 2.4' }, B)
    expect(box.messages.message(id)).toMatchObject({ subject: 'Release 2.4', facts: {} })
    expect(db.prepare<[string], { subject: string; facts: string }>(`SELECT subject, facts FROM mail WHERE id = ?`).get(id)).toEqual({ subject: 'Release 2.4', facts: '{}' })
    expect(box.messages.message(send({ sender: A }, B))?.subject).toBeNull()
  })
})

describe('a question’s choices have a column of their own (v70, #1630)', () => {
  it('round-trip as stored and never ride in facts', () => {
    const { box, send, db } = world()
    const id = send({ sender: A, needsReply: true, choices: ['main', 'release/1.4'] }, 'person')
    expect(box.messages.message(id)).toMatchObject({ choices: ['main', 'release/1.4'], facts: {} })
    expect(db.prepare<[string], { choices: string; facts: string }>(`SELECT choices, facts FROM mail WHERE id = ?`).get(id)).toEqual({ choices: '["main","release/1.4"]', facts: '{}' })
    expect(box.messages.message(send({ sender: A }, B))?.choices).toBeNull()
  })

  it('read as many as the sender gave (design §5.2 caps none), as none when what is stored is not a list of strings, and a key of that name in facts is not a choice', () => {
    const { box, send, db } = world()
    const id = send({ sender: A, needsReply: true }, 'person')
    db.prepare(`UPDATE mail SET choices = ? WHERE id = ?`).run('["only one"]', id)
    expect(box.messages.message(id)?.choices).toEqual(['only one'])
    for (const raw of ['[]', '{"a":1}', 'not json', '[1,2]']) {
      db.prepare(`UPDATE mail SET choices = ? WHERE id = ?`).run(raw, id)
      expect(box.messages.message(id)?.choices).toBeNull()
    }
    db.prepare(`UPDATE mail SET choices = NULL, facts = ? WHERE id = ?`).run('{"choices":["x","y"]}', id)
    expect(box.messages.message(id)?.choices).toBeNull()
  })
})
