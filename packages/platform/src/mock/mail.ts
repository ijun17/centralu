import type { MailItem, MailParty } from '@cc/protocol/client'
import { offersChoices, offersNoChoices } from '@cc/protocol/client'
import type { MailPort } from '../ports/index.js'
import type { MockClock } from './clock.js'
import type { Emit } from './event-bus.js'
import { mockError } from './mock-error.js'

const PERSON: MailParty = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
/** One page of the Inbox's "All mail", as the host's (`MailPerson`) */
const FEED_PAGE = 50

/** A mock session as a mailbox party: `session:mock/<id>`, named by what the test gives */
export function mockSessionParty(sessionId: string, name: string, state = 'idle'): MailParty {
  return { address: `session:mock/${sessionId}`, kind: 'session', sessionId, name, state }
}

/** A mail as the mock keeps it: what the window reads, and whether its one recipient still owes a reply */
type Kept = { item: MailItem; owed: boolean }

/**
 * The person's mailbox (design §8), in memory: one mail at a time, with the host's rules a screen shows (the marks of a mail, what a reply
 * and Done take off, what a read reads) and none of the delivery. `tooling/mail-mock-parity.test.ts` plays one script on this and on the
 * host's `MailPerson` and compares what the window reads, so the two cannot drift
 */
export class MailMock {
  /** Oldest first */
  private readonly mails: Kept[] = []

  constructor(
    private readonly clock: MockClock,
    private readonly emit: Emit,
  ) {}

  /** Puts a mail in the mailbox, to the person unless `to` says otherwise, needing a reply unless `needsReply` is false; its id */
  seed(spec: { from: MailParty; body: string; to?: MailParty; needsReply?: boolean; choices?: string[]; replyTo?: string }): string {
    const to = spec.to ?? PERSON
    const id = this.write({ sender: spec.from, to, body: spec.body, needsReply: spec.needsReply ?? true, ...(spec.choices ? { choices: spec.choices } : {}), ...(spec.replyTo ? { replyTo: spec.replyTo } : {}) })
    this.emit({ type: 'mail_changed', toPerson: to.kind === 'person' })
    return id
  }

  private write(m: { sender: MailParty; to: MailParty; body: string; needsReply: boolean; choices?: string[]; replyTo?: string; choice?: { n: number; text: string } }): string {
    const id = `mock.m_${this.clock.next()}`
    // As the host's store: a reply is in its target's chain, anything else starts one
    const target = m.replyTo === undefined ? undefined : this.mails.find((k) => k.item.id === m.replyTo)
    const item: MailItem = {
      id,
      sender: m.sender,
      to: m.to,
      body: m.body,
      ...(m.choices ? { choices: m.choices } : {}),
      replyTo: m.replyTo ?? null,
      choice: m.choice ?? null,
      createdAt: this.clock.now(),
      unread: m.to.kind === 'person',
      needsReply: m.needsReply,
      answered: false,
      rootId: target?.item.rootId ?? id,
      chainSize: 1,
    }
    this.mails.push({ item, owed: m.needsReply })
    return id
  }

  private must(id: string): Kept {
    const k = this.mails.find((m) => m.item.id === id)
    if (!k) throw mockError(`There is no mail ${id}.`, 'refused')
    return k
  }

  /** As `MailPerson`'s item: a copy, its mark up while its recipient owes a reply, with its chain's size */
  private shown(k: Kept): MailItem {
    return { ...k.item, needsReply: k.owed, chainSize: this.chainOf(k).length }
  }

  /** Its reply chain, first to last */
  private chainOf(k: Kept): Kept[] {
    return this.mails.filter((m) => m.item.rootId === k.item.rootId)
  }

  /** The person acted on a mail sent to them: read, as the host reads it (`MailPerson.answer`, `done`) */
  private readBy(k: Kept): void {
    if (k.item.to.kind === 'person') k.item.unread = false
  }

  readonly mail: MailPort = {
    inbox: async (before) => {
      const newest = [...this.mails].reverse()
      const mine = newest.filter((k) => k.item.to.kind === 'person' || k.item.sender.kind === 'person')
      const from = before === undefined ? 0 : mine.findIndex((k) => k.item.id === before) + 1
      const page = before !== undefined && from === 0 ? [] : mine.slice(from, from + FEED_PAGE + 1)
      return {
        waiting: newest.filter((k) => k.owed && k.item.to.kind === 'person').map((k) => this.shown(k)),
        feed: page.slice(0, FEED_PAGE).map((k) => this.shown(k)),
        older: page.length > FEED_PAGE,
      }
    },
    read: async (id) => {
      const k = this.must(id)
      // Opening a mail reads its whole chain, as the host's `MailPerson.read`
      const chain = this.chainOf(k)
      const unread = chain.filter((c) => c.item.unread)
      for (const c of unread) c.item.unread = false
      if (unread.length > 0) this.emit({ type: 'mail_changed', toPerson: true })
      const answers = k.item.replyTo === null ? undefined : this.mails.find((m) => m.item.id === k.item.replyTo)
      return {
        mail: this.shown(k),
        answers: answers ? this.shown(answers) : null,
        replies: this.mails.filter((m) => m.item.replyTo === id).map((m) => this.shown(m)),
        chain: chain.map((c) => this.shown(c)),
      }
    },
    answer: async (id, text, choice) => {
      const k = this.must(id)
      // As `MailPerson.answer`: a choice is one of the mail's by number; 0, which the window's reply mode sends with words of its own, is an answer in words
      const { choices } = k.item
      const n = choice ? choice : undefined
      if (!choices && n !== undefined) throw mockError(offersNoChoices(id), 'refused')
      if (choices && n !== undefined && (n < 0 || n > choices.length)) throw mockError(`${offersChoices(id)}.`, 'refused')
      const picked = choices && n !== undefined ? { n, text: choices[n - 1] ?? '' } : undefined
      const to = k.item.sender.kind === 'person' ? k.item.to : k.item.sender
      const sent = this.write({ sender: PERSON, to, body: text, needsReply: false, replyTo: id, ...(picked ? { choice: picked } : {}) })
      // As `Mailbox.reply`: only a mark still up is taken off, as answered
      if (k.owed) k.item.answered = true
      k.owed = false
      this.readBy(k)
      this.emit({ type: 'mail_changed', toPerson: true })
      return { id: sent }
    },
    done: async (id) => {
      const k = this.must(id)
      k.owed = false
      this.readBy(k)
      this.emit({ type: 'mail_changed', toPerson: true })
    },
  }
}
