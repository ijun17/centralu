import type { MailRow, MailStore } from '../dev-services/store/mailbox.js'
import { isPerson, parseAddress } from '../kernel/address.js'
import type { MailReach } from './reach.js'
import { shortId } from '../kernel/session-ref.js'
import { find } from '../kernel/find.js'
import { MailRefused, type ReaderMail, type MailRead, type MailView } from './port.js'
import type { MiniappRef } from '../miniapps/port.js'
import { stillOwed, laterOf } from './answers.js'

export type MailQuery = { words?: readonly string[]; since?: number; unanswered?: 'by me' | 'by them'; party?: string }


export type AppAnswers = {
  state: 'waiting' | 'answered' | 'handled'
  why?: string
  error?: string
  by?: string
  replies: { id: string; text: string; at: number; choice?: { n: number; text: string } }[]
}

export type AppMail = {
  appMail(app: MiniappRef, toSessionId: string, mail: { text: string; needsReply: boolean; choices?: readonly string[] }): string
  appAnswers(app: MiniappRef, mailId: string): AppAnswers | null
}

type ReadsDeps = {
  records: MailStore
  reach: Pick<MailReach, 'labelOf' | 'shownId' | 'parentOf'>
  now: () => number
  assistant: () => string | null
}

export class MailReads {
  constructor(private readonly d: ReadsDeps) {}

  read(reader: string, mailId: string): MailRead {
    const m = this.readable(reader, mailId)
    const item = (x: MailRow) => this.item(x, reader)
    const answered = m.replyTo === null ? undefined : this.d.records.messages.message(m.replyTo)
    const answers = answered && this.mayRead(reader, answered) ? item(answered) : null
    const replies = this.d.records.messages.repliesTo(m.id).filter((x) => this.mayRead(reader, x)).map(item)
    if (this.d.records.messages.recipient(m.id, reader)) this.d.records.delivery.markRead(reader, [m.id], this.d.now())
    return { mail: item(m), answers, replies }
  }

  unread(reader: string, fits: (items: readonly ReaderMail[]) => boolean): { items: ReaderMail[]; more: number } {
    const all = this.d.records.delivery.unreadFor(reader)
    const items: ReaderMail[] = []
    for (const { message } of all) {
      const next = this.item(message, reader)
      if (items.length > 0 && !fits([...items, next])) break
      items.push(next)
    }
    this.d.records.delivery.markRead(reader, items.map((i) => i.message.id), this.d.now())
    return { items, more: all.length - items.length }
  }

  find(reader: string, q: MailQuery): (() => ReaderMail)[] {
    const assistant = this.d.assistant()
    if (q.party !== undefined && q.party === assistant && reader !== assistant) throw new MailRefused({ why: 'assistant_mail' })
    const hidden = reader === assistant || assistant === null ? undefined : assistant
    const filtered = q.since !== undefined || q.unanswered !== undefined || q.party !== undefined
    const rows =
      !filtered && !q.words?.length
        ? this.mine(reader)
        : this.d.records.messages.search({
            party: q.party ?? reader,
            ...(hidden ? { hidden } : {}),
            ...(q.since !== undefined ? { since: q.since } : {}),
            ...(q.unanswered === 'by me' ? { unansweredBy: reader } : q.unanswered === 'by them' ? { unansweredFrom: reader } : {}),
          })
    const ranked = q.words?.length ? find(q.words, rows, (m) => [m.body, this.d.reach.labelOf(m.sender, reader)]) : rows
    return ranked.map((m) => () => this.item(m, reader))
  }

  private mine(reader: string): MailRow[] {
    const unread = this.d.records.delivery.unreadFor(reader).map((p) => p.message)
    const owed = this.d.records.messages.search({ unansweredBy: reader })
    const seen = new Set<string>()
    return [...unread, ...owed]
      .filter((m) => !seen.has(m.id) && seen.add(m.id))
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
  }

  appAnswers(app: string, mailId: string): AppAnswers | null {
    const m = this.d.records.messages.message(mailId.trim())
    if (!m || m.sender !== app) return null
    const rows = this.d.records.messages.recipients(m.id)
    const replies = rows
      .flatMap((row) => (row.answerId === null ? [] : [this.d.records.messages.message(row.answerId)]))
      .filter((r): r is MailRow => r !== undefined)
      .map((r) => ({ id: r.id, text: r.body, at: r.createdAt, ...(r.facts.choice ? { choice: r.facts.choice } : {}) }))
    if (replies.length > 0) return { state: 'answered', replies }
    if (rows.some((r) => r.settled === null)) return { state: 'waiting', replies }
    const h = m.facts.handled
    const by = h?.by ? parseAddress(h.by) : null
    return { state: 'handled', ...(h ? { why: h.why } : {}), ...(h?.error ? { error: h.error } : {}), ...(by?.kind === 'session' ? { by: by.sessionId } : {}), replies }
  }

  view(reader: string): MailView {
    return {
      me: reader,
      starter: this.d.reach.parentOf(reader),
      party: (address) => (isPerson(address) ? null : { name: this.d.reach.labelOf(address, reader), id: shortId(this.d.reach.shownId(address, reader)) }),
      message: (id) => this.d.records.messages.message(id) ?? null,
      owed: (other, rootId) => stillOwed(this.d.records, reader, other, rootId),
      later: (askId, by) => laterOf(this.d.records, askId, by),
    }
  }


  private readable(reader: string, mailId: string): MailRow {
    const m = this.d.records.messages.message(mailId.trim())
    if (!m || !this.mayRead(reader, m)) throw new MailRefused({ why: 'unknown_message', mailId })
    return m
  }

  mayRead(reader: string, m: MailRow): boolean {
    const assistant = this.d.assistant()
    if (assistant === null || reader === assistant) return true
    return m.sender !== assistant && !this.d.records.messages.recipient(m.id, assistant)
  }

  item(m: MailRow, reader: string): ReaderMail {
    const to = this.d.records.messages.recipients(m.id)
    return { message: m, row: to.find((r) => r.recipient === reader) ?? null, to, answer: this.d.records.replies.isAnswer(m) }
  }
}
