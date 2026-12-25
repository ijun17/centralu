import type { MailItem, MailParty } from '@cc/protocol/client'
import { closingFiles, offersChoices, offersNoChoices, plainLines } from '@cc/protocol/client'
import type { HostCalls } from '../ports/index.js'
import type { MockClock } from './clock.js'
import type { Emit } from './event-bus.js'
import { mockError } from './mock-error.js'

const PERSON: MailParty = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
export const CENTRALU: MailParty = { address: 'centralu', kind: 'centralu', sessionId: null, name: null, state: null }
const FEED_PAGE = 50

export function mockSessionParty(sessionId: string, name: string, state = 'idle'): MailParty {
  return { address: `session:mock/${sessionId}`, kind: 'session', sessionId, name, state }
}

type Kept = { item: MailItem; owed: boolean }

export class MailMock {
  private readonly mails: Kept[] = []

  constructor(
    private readonly clock: MockClock,
    private readonly emit: Emit,
  ) {}

  seed(spec: { from: MailParty; body: string; to?: MailParty; needsReply?: boolean; choices?: string[]; replyTo?: string }): string {
    const to = spec.to ?? PERSON
    const id = this.write({ sender: spec.from, to, body: spec.body, needsReply: spec.needsReply ?? true, ...(spec.choices ? { choices: spec.choices } : {}), ...(spec.replyTo ? { replyTo: spec.replyTo } : {}) })
    const toPerson = to.kind === 'person'
    this.emit({ type: 'mail_changed', toPerson, ...(toPerson || spec.from.kind === 'person' ? {} : { chain: this.must(id).item.rootId }) })
    return id
  }

  private write(m: { sender: MailParty; to: MailParty; body: string; needsReply: boolean; choices?: string[]; replyTo?: string; choice?: { n: number; text: string } }): string {
    const id = `mock.m_${this.clock.next()}`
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

  private shown(k: Kept): MailItem {
    const chain = this.chainOf(k)
    const first = (chain[0] ?? k).item
    return { ...k.item, needsReply: k.owed, chainSize: chain.length, chainFirst: plainLines(first.sender.kind === 'person' ? closingFiles(first).text : first.body, 1, 140) }
  }

  private chainOf(k: Kept): Kept[] {
    return this.mails.filter((m) => m.item.rootId === k.item.rootId)
  }

  private readBy(k: Kept): void {
    if (k.item.to.kind === 'person') k.item.unread = false
  }

  readonly mail: HostCalls['mail'] = {
    inbox: async ({ before } = {}) => {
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
    peek: async ({ id }) => ({ mail: this.shown(this.must(id)) }),
    read: async ({ id }) => {
      const k = this.must(id)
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
    answer: async ({ id, text, choice }) => {
      const k = this.must(id)
      const { choices } = k.item
      const n = choice ? choice : undefined
      if (!choices && n !== undefined) throw mockError(offersNoChoices(id), 'refused')
      if (choices && n !== undefined && (n < 0 || n > choices.length)) throw mockError(`${offersChoices(id)}.`, 'refused')
      const picked = choices && n !== undefined ? { n, text: choices[n - 1] ?? '' } : undefined
      const to = k.item.sender.kind === 'person' ? k.item.to : k.item.sender
      const sent = this.write({ sender: PERSON, to, body: text, needsReply: false, replyTo: id, ...(picked ? { choice: picked } : {}) })
      if (k.owed) k.item.answered = true
      k.owed = false
      this.readBy(k)
      this.emit({ type: 'mail_changed', toPerson: true })
      return { id: sent }
    },
    done: async ({ id }) => {
      const k = this.must(id)
      k.owed = false
      this.readBy(k)
      this.emit({ type: 'mail_changed', toPerson: true })
    },
  }
}
