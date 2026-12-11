import type { MailRow, MailStore } from '../dev-services/store/mailbox.js'
import { isPerson, parseAddress } from '../kernel/address.js'
import type { MailReach } from './reach.js'
import { shortId } from '../kernel/session-ref.js'
import { find } from '../kernel/find.js'
import { MailRefused, type ReaderMail, type MailRead, type MailView } from './port.js'
import type { AppRef } from '../apps/port.js'
import { stillOwed } from './answers.js'

/** `find`'s filters, as the mailbox reads them: `party` an address, `since` a time */
export type MailQuery = { words?: readonly string[]; since?: number; unanswered?: 'by me' | 'by them'; party?: string }


/**
 * What an app reads of mail it sent (design §7, §12): where it stands, why when it was handled without a reply (`HandledWhy`, `by` a
 * session id), and every reply, oldest first, with the choice picked when the mail had choices
 */
export type AppAnswers = {
  state: 'waiting' | 'answered' | 'handled'
  why?: string
  error?: string
  by?: string
  replies: { id: string; text: string; at: number; choice?: { n: number; text: string } }[]
}

/** What an app reaches of the mail (design §7, §12), which `MailSessionsView` serves */
export type AppMail = {
  /** Mail from an app of this host to a session (design §7: its task; §12: what `notify` sends). Returns the mail's id; throws the mailbox's refusal */
  appMail(app: AppRef, toSessionId: string, mail: { text: string; needsReply: boolean; choices?: readonly string[] }): string
  /** What an app reads of mail it sent (design §7, §12); null when it is not that app's */
  appAnswers(app: AppRef, mailId: string): AppAnswers | null
}

/** What it reads with: the mailbox's records and reach, its clock, and who the Assistant is */
type ReadsDeps = {
  records: MailStore
  reach: Pick<MailReach, 'labelOf' | 'shownId' | 'parentOf' | 'isAssistant'>
  now: () => number
  /** The Assistant's address, or null while there is none: only the Assistant reads the Assistant's mail */
  assistant: () => string | null
}

/**
 * What a reader reads of the mail (design §3 read and find): a mail with what it answers and its replies, the unread mail that fits one
 * read, a search, and how the reader names parties. The reads rule holds for each: the Assistant's mail is the Assistant's alone.
 */
export class MailReads {
  constructor(private readonly d: ReadsDeps) {}

  /** `read` with a mail id: that mail, what it answers and its replies, as the reader may read them; the mail is marked read when it was sent it */
  read(reader: string, mailId: string): MailRead {
    const m = this.readable(reader, mailId)
    const item = (x: MailRow) => this.item(x, reader)
    const answered = m.replyTo === null ? undefined : this.d.records.messages.message(m.replyTo)
    const answers = answered && this.mayRead(reader, answered) ? item(answered) : null
    const replies = this.d.records.messages.repliesTo(m.id).filter((x) => this.mayRead(reader, x)).map(item)
    if (this.d.records.messages.recipient(m.id, reader)) this.d.records.delivery.markRead(reader, [m.id], this.d.now())
    return { mail: item(m), answers, replies }
  }

  /**
   * `read` with no id: the reader's unread mail, oldest first, as many as `fits` one read (the first always), marked read; `more`: how
   * many are left unread. `fits` is the tool's, which words them: what counts is the whole text it delivers (design §5.3)
   */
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

  /**
   * `find`: mail the reader may read, newest first. With no filter: its unread mail and the mail waiting for its reply. Words are the
   * one search (find.ts): each string matched whole, the mail more of them match first
   */
  find(reader: string, q: MailQuery): ReaderMail[] {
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
    return ranked.map((m) => this.item(m, reader))
  }

  /** The reader's unread mail and the mail waiting for its reply, newest first */
  private mine(reader: string): MailRow[] {
    const unread = this.d.records.delivery.unreadFor(reader).map((p) => p.message)
    const owed = this.d.records.messages.search({ unansweredBy: reader })
    const seen = new Set<string>()
    return [...unread, ...owed]
      .filter((m) => !seen.has(m.id) && seen.add(m.id))
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
  }

  /** What app `app` reads of its mail `mailId` (`AppAnswers`); null when it is not mail that app sent */
  appAnswers(app: string, mailId: string): AppAnswers | null {
    const m = this.d.records.messages.message(mailId.trim())
    if (!m || m.sender !== app) return null
    // Only answers (docs/plans/mail-kinds.md §2.2 rule 7): the mails its rows name as the answer that ended them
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

  /** How `reader` names parties, for the words given to it */
  view(reader: string): MailView {
    return {
      me: reader,
      starter: this.d.reach.parentOf(reader),
      assistant: this.d.reach.isAssistant(reader),
      party: (address) => (isPerson(address) ? null : { name: this.d.reach.labelOf(address, reader), id: shortId(this.d.reach.shownId(address, reader)) }),
      message: (id) => this.d.records.messages.message(id) ?? null,
      owed: (other, rootId) => stillOwed(this.d.records, reader, other, rootId),
    }
  }


  private readable(reader: string, mailId: string): MailRow {
    const m = this.d.records.messages.message(mailId.trim())
    if (!m || !this.mayRead(reader, m)) throw new MailRefused({ why: 'unknown_message', mailId })
    return m
  }

  /** The reads rule (docs/agent-host/tool-profiles.md "Mail"): the Assistant reads all mail, any other reader all but the Assistant's */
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
