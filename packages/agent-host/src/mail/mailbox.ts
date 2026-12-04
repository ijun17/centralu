import { oneLineText, type MailChoices } from '@cc/protocol'
import type { MailFacts, MailRow, MailboxRecords, RecipientRow, StoredMail } from '../dev-services/store/mailbox.js'
import { CENTRALU, isPerson, parseAddress, senderKind } from './address.js'
import type { MessageService } from './messages.js'
import type { MailReach } from './reach.js'
import { shortId } from '../tools/session-ref.js'
import { READ_CHAIN, hash16 } from './rules.js'

/*
 * The mailbox (#2633, docs/agent-host/tool-profiles.md "Mail"): mail between parties, each one needing a reply or not, a reply
 * naming the one mail it answers, and choices a reply picks by number. A mail's "needs reply" mark is per recipient: a reply
 * from that recipient or `handled` by either side takes it off. Nothing here is work: no task, no report, no turn.
 *
 * It holds the rules and the facts; what an agent reads is the MCP module's (`MailTexts`, tools/mail-tool.ts). A refusal is
 * thrown as `MailRefused` with its facts, for the caller to put in words.
 */

/** The words a mail's body may have: the read limit (20,000) less what Centralu adds around it */
export const BODY_CHARS = 19_000
/** A choice's longest, on one line */
const CHOICE_CHARS = 80
/** How many replies a read shows under the mail */
const READ_REPLIES = 10
/** How much unread mail one read shows: about one read's limit */
const READ_UNREAD_CHARS = 20_000

/** How a reader names parties: its address, and each party's name and the id it writes it with (null for the person) */
export type MailView = { me: string; party(address: string): { name: string; id: string } | null }

/** Why a session that owed replies stopped answering them (W19) */
export type StopReason = { why: 'person' } | { why: 'error'; error: string } | { why: 'limit' } | { why: 'archived' }

/** What Centralu says to an agent about mail, in the MCP module's words (docs/agent-host/tool-profiles.md "Mail"); the mailbox gives the facts */
export type MailTexts = {
  /** W16: the recipient of `mail` marked it handled without replying; `by` is the session's label and id, or null for the person */
  handledWithoutReply(mail: MailRow, by: { name: string; id: string } | null): string
  /** W7 to W11: mail given to its reader in one input, one mail whole or a list of several */
  delivered(items: readonly MailItem[], view: MailView): string
  /** W17: the reader rested without replying to these */
  reminder(items: readonly MailItem[], view: MailView): string
  /** W18: `by` did not answer `mail` after two reminders, so Centralu marked it handled */
  unansweredAfterReminders(mail: MailRow, by: { name: string; id: string }): string
  /** W19: `by` stopped without answering `mail`, so Centralu marked it handled */
  stoppedWithout(mail: MailRow, by: { name: string; id: string }, reason: StopReason): string
}

/** Why a call was refused, as facts: the MCP module says each in its words */
export type Refusal =
  | { why: 'unknown_message'; mailId: string }
  | { why: 'not_yours'; mailId: string }
  | { why: 'notice'; mailId: string }
  | { why: 'choice_needed'; mailId: string; choices: MailChoices; given?: number }
  | { why: 'no_choices'; mailId: string }
  | { why: 'choice_zero_text' }
  | { why: 'bad_choices' }
  | { why: 'empty' }
  | { why: 'too_long'; limit: number }
  | { why: 'untrusted'; to: string; project: string }
  | { why: 'cannot_write'; to: string; reason: 'gone' | 'no_mailbox' | 'not_allowed' | 'elsewhere' | 'bad_address' }
  | { why: 'assistant_mail' }
  | { why: 'no_parent'; byApp: boolean }
  | { why: 'across'; text: string }

export class MailRefused extends Error {
  constructor(readonly refusal: Refusal) {
    super(`mail refused: ${refusal.why}`)
    this.name = 'MailRefused'
  }
}

const refused = (r: Refusal): MailRefused => new MailRefused(r)

/** A mail as a reader sees it: the reader's own row when it was sent it */
export type MailItem = { message: MailRow; row: RecipientRow | null; to: readonly RecipientRow[] }
/** `read` with a mail id: the mail, what it answers (nearest first, up to the root or `READ_CHAIN`) and its replies, oldest first */
export type MailRead = { mail: MailItem; answers: MailItem[]; replies: MailItem[] }
/** `handled`: on mail sent to the caller, `done`; on its own, `withdrawn` (the recipients still owing a reply); `already` when nothing was open */
export type Handled = { how: 'done'; mail: MailRow } | { how: 'withdrawn'; mail: MailRow; from: string[] } | { how: 'already'; mail: MailRow }
/** `find`'s filters, as the mailbox reads them: `party` an address, `since` a time */
export type MailQuery = { words?: readonly string[]; since?: number; unanswered?: 'by me' | 'by them'; party?: string; limit: number }

export class Mailbox {
  constructor(
    private readonly records: MailboxRecords,
    private readonly reach: MailReach,
    private readonly writes: MessageService['writes'],
    private readonly opts: {
      texts: MailTexts
      now?: () => number
      /** The session that took over from a gone one by a handoff, by address; null when none */
      heirOf?: (address: string) => string | null
      /** The Assistant's address, or null while there is none: only the Assistant reads the Assistant's mail */
      assistant: () => string | null
    },
  ) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now()
  }

  /** A new mail from `from` (a session, the person writing from a hub, or an app) to one party */
  send(from: string, input: { to: string; text: string; needsReply: boolean; choices?: readonly string[]; id?: string; via?: string }): StoredMail {
    const text = checkedText(input.text)
    const choices = input.choices && input.choices.length > 0 ? checkedChoices(input.choices) : null
    const to = this.writable(from, input.to)
    return this.writes.run(() => {
      const now = this.now()
      return this.writes.put(
        { ...(input.id ? { id: input.id } : {}), sender: from, kind: 'message', body: text, needsReply: input.needsReply, choices, origin: senderKind(from) === 'person' ? 'person' : senderKind(from) === 'app' ? 'app' : 'mail' },
        [this.writes.row(to, { dueAt: now, ...(input.via ? { via: input.via } : {}) })],
      )
    })
  }

  /**
   * A reply to mail `mailId` the caller sent or was sent: it goes to the other side (the sender, or the one it was sent to), or to
   * the session that took over from it, and takes the caller's own mark off. Mail with choices needs one picked
   */
  reply(from: string, input: { mailId: string; text?: string; choice?: number; id?: string }): { message: StoredMail; answers: MailRow; to: string } {
    const target = this.own(from, input.mailId)
    if (target.sender === CENTRALU) throw refused({ why: 'notice', mailId: target.id })
    const choice = pickedChoice(target, input.choice, input.text)
    const text = input.text?.trim() ? checkedText(input.text) : (choice?.text ?? checkedText(''))
    const other = target.sender === from ? (this.records.recipients(target.id)[0]?.recipient ?? null) : target.sender
    if (other === null) throw refused({ why: 'unknown_message', mailId: target.id })
    const app = senderKind(other) === 'app'
    // An app takes no delivery: it reads the replies to its mail itself (docs/agent-host/tool-profiles.md "Mail")
    const to = app ? other : this.writable(from, this.heir(other))
    return this.writes.run(() => {
      const now = this.now()
      const facts: MailFacts = choice ? { choice } : {}
      const message = this.writes.put(
        { ...(input.id ? { id: input.id } : {}), sender: from, kind: 'message', body: text, needsReply: false, replyTo: target.id, facts, origin: senderKind(from) === 'person' ? 'person' : 'mail' },
        [this.writes.row(to, app ? { dueAt: now, deliveredAt: now, readAt: now } : { dueAt: now })],
      )
      if (target.sender !== from) this.records.settle(target.id, from, 'answered', now, message.id)
      return { message, answers: target, to }
    })
  }

  /** `handled` on mail the caller was sent (it needs nothing from it: its sender is told) or sent (it waits for no answer: nobody is told) */
  handled(by: string, mailId: string): Handled {
    const m = this.own(by, mailId)
    return this.writes.run(() => {
      const now = this.now()
      if (m.sender === by) {
        const open = this.records.recipients(m.id).filter((r) => m.needsReply && r.settled === null).map((r) => r.recipient)
        if (open.length === 0) return { how: 'already', mail: m }
        this.records.settle(m.id, 'all', 'withdrawn', now)
        this.writes.changed(m, open)
        return { how: 'withdrawn', mail: m, from: open }
      }
      const row = this.records.recipient(m.id, by)
      if (!m.needsReply || !row || row.settled !== null || row.answerId !== null) return { how: 'already', mail: m }
      this.records.settle(m.id, by, 'done', now)
      this.writes.changed(m, [by])
      this.tellSender(m, by)
      return { how: 'done', mail: m }
    })
  }

  /** `read` with a mail id: that mail, what it answers and its replies, as the reader may read them; the mail is marked read when it was sent it */
  read(reader: string, mailId: string): MailRead {
    const m = this.readable(reader, mailId)
    const item = (x: MailRow) => this.item(x, reader)
    const answers = this.records.chain(m.id, READ_CHAIN).filter((x) => this.mayRead(reader, x)).map(item)
    const replies = this.records.repliesTo(m.id, READ_REPLIES).filter((x) => this.mayRead(reader, x)).map(item)
    if (this.records.recipient(m.id, reader)) this.records.markRead(reader, [m.id], this.now())
    return { mail: item(m), answers, replies }
  }

  /** `read` with no id: the reader's unread mail, oldest first, about one read's worth, marked read */
  unread(reader: string): MailItem[] {
    const items: MailItem[] = []
    let chars = 0
    for (const { message } of this.records.unreadFor(reader)) {
      if (items.length > 0 && chars + message.body.length > READ_UNREAD_CHARS) break
      items.push(this.item(message, reader))
      chars += message.body.length
    }
    this.records.markRead(reader, items.map((i) => i.message.id), this.now())
    return items
  }

  /** `find`: mail the reader may read, newest first. With no filter: its unread mail and the mail waiting for its reply */
  find(reader: string, q: MailQuery): MailItem[] {
    const assistant = this.opts.assistant()
    if (q.party !== undefined && q.party === assistant && reader !== assistant) throw refused({ why: 'assistant_mail' })
    const hidden = reader === assistant || assistant === null ? undefined : assistant
    const plain = q.words === undefined && q.since === undefined && q.unanswered === undefined && q.party === undefined
    const rows = plain
      ? this.mine(reader, q.limit)
      : this.records.search({
          party: q.party ?? reader,
          ...(hidden ? { hidden } : {}),
          ...(q.words ? { words: q.words } : {}),
          ...(q.since !== undefined ? { since: q.since } : {}),
          ...(q.unanswered === 'by me' ? { unansweredBy: reader } : q.unanswered === 'by them' ? { unansweredFrom: reader } : {}),
          limit: q.limit,
        })
    return rows.map((m) => this.item(m, reader))
  }

  /** The reader's unread mail and the mail waiting for its reply, newest first */
  private mine(reader: string, limit: number): MailRow[] {
    const unread = this.records.unreadFor(reader).map((p) => p.message)
    const owed = this.records.search({ unansweredBy: reader, limit })
    const seen = new Set<string>()
    return [...unread, ...owed]
      .filter((m) => !seen.has(m.id) && seen.add(m.id))
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
      .slice(0, limit)
  }

  /** How `reader` names parties, for the words given to it */
  view(reader: string): MailView {
    return { me: reader, party: (address) => (isPerson(address) ? null : { name: this.reach.labelOf(address, reader), id: shortId(this.reach.shownId(address, reader)) }) }
  }

  /** The mail waiting to go to `recipient` now, oldest first: all of it goes in one input (docs/agent-host/tool-profiles.md "Mail") */
  pending(recipient: string): MailItem[] {
    return this.records
      .pendingFor(recipient, this.now())
      .filter(({ message }) => message.sender !== recipient)
      .map(({ message }) => this.item(message, recipient))
  }

  /** The input that gives `items` to `recipient`: its words, and which mails it gives whole (one mail alone is read by it) */
  input(recipient: string, items: readonly MailItem[]): { text: string; whole: string[] } {
    return { text: this.opts.texts.delivered(items, this.view(recipient)), whole: items.length === 1 ? items.map((i) => i.message.id) : [] }
  }

  /** The reader took `ids` in: delivered, and read when given whole */
  delivered(recipient: string, ids: readonly string[], whole: readonly string[], at: number): void {
    this.writes.run(() => {
      this.records.markDelivered(recipient, ids, at, null)
      if (whole.length > 0) this.records.markRead(recipient, whole, at)
    })
  }

  /**
   * The mail `recipient` was given and has not answered, which a reminder may name now: delivered, its mark on, and not set aside by the
   * cycle rule. A mail waits on its own answer when the reader, after it got it, sent mail that needs a reply and has none yet: only the one
   * that got its mail last in a ring of sessions is reminded
   */
  unanswered(recipient: string): { row: RecipientRow; item: MailItem }[] {
    return this.records.awaitingAnswer(recipient).flatMap((row) => {
      const m = this.records.message(row.messageId)
      if (!m) return []
      const asked = this.records.search({ unansweredFrom: recipient, since: row.deliveredAt ?? m.createdAt, limit: 1 })
      return asked.length > 0 ? [] : [{ row, item: this.item(m, recipient) }]
    })
  }

  /** W17's words for these rows, each counted as reminded once more */
  remind(recipient: string, rows: readonly { row: RecipientRow; item: MailItem }[]): string {
    const now = this.now()
    this.writes.run(() => {
      for (const { row } of rows) this.records.countReminder(row.messageId, recipient, now)
    })
    return this.opts.texts.reminder(rows.map((r) => r.item), this.view(recipient))
  }

  /** Two reminders went unanswered: the mail is marked handled for its reader, and its sender told (W18) */
  handledAfterReminders(recipient: string, row: RecipientRow): void {
    const m = this.records.message(row.messageId)
    if (!m) return
    this.writes.run(() => {
      if (this.records.settle(m.id, recipient, 'done', this.now()) === 0) return
      this.writes.changed(m, [recipient])
      this.notice(m.sender, `unanswered:${m.id}:${hash16([recipient])}`, (by) => this.opts.texts.unansweredAfterReminders(m, by), recipient)
    })
  }

  /** `session` stopped or was archived owing replies: each mail it owed one is marked handled for it, and each sender told why (W19) */
  stopped(session: string, reason: StopReason): void {
    this.writes.run(() => {
      for (const row of this.records.owedBy(session)) {
        const m = this.records.message(row.messageId)
        // An archived reader's mail that waits for it is not given it if it comes back: `gone`, as the store holds back
        if (!m || this.records.settle(m.id, session, reason.why === 'archived' ? 'gone' : 'done', this.now()) === 0) continue
        this.writes.changed(m, [session])
        this.notice(m.sender, `stopped:${m.id}:${hash16([session])}`, (by) => this.opts.texts.stoppedWithout(m, by, reason), session)
      }
    })
  }

  /** A notice from Centralu to a session `to` about `about`, named as `to` names it; none to the person, an app or another computer's party */
  private notice(to: string, dedupeKey: string, body: (about: { name: string; id: string }) => string, about: string): void {
    if (parseAddress(to)?.kind !== 'session' || isPerson(to)) return
    const by = this.view(to).party(about) ?? { name: 'the person', id: 'person' }
    this.writes.put({ sender: CENTRALU, kind: 'notice', body: body(by), facts: {}, dedupeKey, origin: 'centralu' }, [this.writes.row(to, { dueAt: this.now() })])
  }

  /** W16 to a session that sent mail its recipient marked handled without replying; the person and an app see it on the mail */
  private tellSender(m: MailRow, by: string): void {
    if (parseAddress(m.sender)?.kind !== 'session' || isPerson(m.sender)) return
    const who = isPerson(by) ? null : { name: this.reach.labelOf(by, m.sender), id: shortId(this.reach.shownId(by, m.sender)) }
    const now = this.now()
    this.writes.put(
      { sender: CENTRALU, kind: 'notice', body: this.opts.texts.handledWithoutReply(m, who), facts: {}, dedupeKey: `handled:${m.id}:${hash16([by])}`, origin: 'centralu' },
      [this.writes.row(m.sender, { dueAt: now })],
    )
  }

  /** The address a mail to `to` goes to, or the refusal: the party must take mail, and a session in a project the person does not trust takes none */
  private writable(from: string, to: string): string {
    const why = this.reach.mayWrite(from, to)
    if (why !== null) throw refused({ why: 'cannot_write', to, reason: why === 'gone' || why === 'no_mailbox' || why === 'elsewhere' || why === 'bad_address' ? why : 'not_allowed' })
    const project = this.reach.projectOf(to)
    if (project !== null && this.reach.untrusted(project)) throw refused({ why: 'untrusted', to, project })
    return to
  }

  /** The session that took over from a gone one, or the party itself */
  private heir(address: string): string {
    return this.reach.gone(address) ? (this.opts.heirOf?.(address) ?? address) : address
  }

  /** Mail the caller sent or was sent; anything else is not there for it */
  private own(by: string, mailId: string): MailRow {
    const m = this.records.message(mailId.trim())
    if (!m) throw refused({ why: 'unknown_message', mailId })
    if (m.sender !== by && !this.records.recipient(m.id, by)) throw refused({ why: 'not_yours', mailId })
    return m
  }

  private readable(reader: string, mailId: string): MailRow {
    const m = this.records.message(mailId.trim())
    if (!m || !this.mayRead(reader, m)) throw refused({ why: 'unknown_message', mailId })
    return m
  }

  /** The reads rule (docs/agent-host/tool-profiles.md "Mail"): the Assistant reads all mail, any other reader all but the Assistant's */
  private mayRead(reader: string, m: MailRow): boolean {
    const assistant = this.opts.assistant()
    if (assistant === null || reader === assistant) return true
    return m.sender !== assistant && !this.records.recipient(m.id, assistant)
  }

  private item(m: MailRow, reader: string): MailItem {
    const to = this.records.recipients(m.id)
    return { message: m, row: to.find((r) => r.recipient === reader) ?? null, to }
  }
}

function checkedText(text: string): string {
  if (text.trim() === '') throw refused({ why: 'empty' })
  if (text.length > BODY_CHARS) throw refused({ why: 'too_long', limit: BODY_CHARS })
  return text
}

/** Choices as stored: 2 to 6, each one short line, none empty and no two the same */
function checkedChoices(c: readonly string[]): MailChoices {
  const choices = c.map((label) => oneLineText(label, CHOICE_CHARS))
  if (choices.length < 2 || choices.length > 6 || choices.includes('') || new Set(choices).size < choices.length) throw refused({ why: 'bad_choices' })
  return choices
}

/** The choice a reply picks from what its mail offers: a number from the list, or 0 (none of them) with words of its own */
function pickedChoice(target: MailRow, choice: number | undefined, text: string | undefined): { n: number; text: string } | undefined {
  if (!target.choices) {
    if (choice !== undefined) throw refused({ why: 'no_choices', mailId: target.id })
    return undefined
  }
  if (choice === undefined || !Number.isInteger(choice) || choice < 0 || choice > target.choices.length) throw refused({ why: 'choice_needed', mailId: target.id, choices: target.choices, ...(choice !== undefined ? { given: choice } : {}) })
  if (choice === 0) {
    if (!text?.trim()) throw refused({ why: 'choice_zero_text' })
    return { n: 0, text: 'None of these' }
  }
  return { n: choice, text: target.choices[choice - 1] ?? '' }
}
