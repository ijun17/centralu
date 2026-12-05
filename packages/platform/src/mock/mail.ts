import type { MailItem, MailParty, MailTaskRow, UnreachedMachine } from '@cc/protocol/client'
import { offersChoices, offersNoChoices } from '@cc/protocol/client'
import type { MailPort } from '../ports/index.js'
import type { MockClock } from './clock.js'
import type { Emit } from './event-bus.js'
import { mockError } from './mock-error.js'

const PERSON: MailParty = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
/** One page of the Inbox's "Everything", as the host's (`MailPerson`) */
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
  /** As `mail.tasks` lists it (#1577) */
  private taskRows: MailTaskRow[] = []
  /** How many a host with more open work listed (#1577) */
  tasksCapped: number | null = null
  /** The linked machines whose tasks a hub could not read (#2268) */
  tasksUnreached: UnreachedMachine[] = []
  /** False stands in for a host that refuses `mail.tasks` */
  knowsTasks = true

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

  /**
   * Puts work on the host's task list with the mail it opens: a needs-reply mail from `owner` to `assignee`. `state` and `outcome` are the
   * host's words (`MailTaskRow`)
   */
  seedTask(spec: { subject: string; owner: MailParty; assignee: MailParty; body?: string; state?: string; outcome?: string }): string {
    const id = this.write({ sender: spec.owner, to: spec.assignee, body: spec.body ?? spec.subject, needsReply: true })
    const now = this.clock.now()
    this.taskRows.push({ id, subject: spec.subject, kind: 'question', owner: spec.owner, assignee: spec.assignee, state: spec.state ?? 'open', outcome: spec.outcome ?? null, createdAt: now, updatedAt: now })
    this.emit({ type: 'mail_changed', toPerson: false })
    return id
  }

  private write(m: { sender: MailParty; to: MailParty; body: string; needsReply: boolean; choices?: string[]; replyTo?: string; choice?: { n: number; text: string } }): string {
    const id = `mock.m_${this.clock.next()}`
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
    }
    this.mails.push({ item, owed: m.needsReply })
    return id
  }

  private must(id: string): Kept {
    const k = this.mails.find((m) => m.item.id === id)
    if (!k) throw mockError(`There is no mail ${id}.`, 'refused')
    return k
  }

  /** As `MailPerson`'s item: a copy, its mark up while its recipient owes a reply */
  private shown(k: Kept): MailItem {
    return { ...k.item, needsReply: k.owed }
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
    tasks: async () => {
      if (!this.knowsTasks) throw mockError('Unknown method: mail.tasks. This Centralu host does not have it; the window may be from another build.')
      return { tasks: this.taskRows.map((t) => ({ ...t })), capped: this.tasksCapped, unreached: this.tasksUnreached.map((m) => ({ ...m })) }
    },
    read: async (id) => {
      const k = this.must(id)
      if (k.item.unread) {
        k.item.unread = false
        this.emit({ type: 'mail_changed', toPerson: true })
      }
      const answers = k.item.replyTo === null ? undefined : this.mails.find((m) => m.item.id === k.item.replyTo)
      return { mail: this.shown(k), answers: answers ? this.shown(answers) : null, replies: this.mails.filter((m) => m.item.replyTo === id).map((m) => this.shown(m)) }
    },
    answer: async (id, text, choice) => {
      const k = this.must(id)
      // As `Mailbox.reply`: mail with choices takes one by number, 0 with words of its own; mail without takes none
      const { choices } = k.item
      if (!choices && choice !== undefined) throw mockError(offersNoChoices(id), 'refused')
      if (choices && (choice === undefined || choice < 0 || choice > choices.length)) throw mockError(`${offersChoices(id)}.`, 'refused')
      const picked = choices && choice !== undefined ? { n: choice, text: choice === 0 ? 'None of these' : (choices[choice - 1] ?? '') } : undefined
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
