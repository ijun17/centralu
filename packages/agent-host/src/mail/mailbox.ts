import type { MailChoices } from '@cc/protocol'
import type {
  MailFacts,
  MailKind,
  MailRow,
  MailStore,
  NewMail,
  NewRecipient,
  StoredMail,
} from '../dev-services/store/mailbox.js'
import { CENTRALU, PERSON, isPerson, parseAddress, senderKind, sessionAddress } from '../kernel/address.js'
import { Handoffs } from './handoff.js'
import { OwedReplies } from './owed-replies.js'
import type { MailTexts } from './mail-texts.js'
import { MailReads } from './mail-reads.js'
import { MailRefused, type Handled, type ReaderMail, type Refusal, type ReplyInput, type ReplyWire } from './port.js'
import { answerTarget, asksUnder, owes } from './answers.js'
import { UlidMaker, messageIdOf } from '../kernel/ids.js'
import { MailChanges, type MailChange } from './mail-changes.js'
import type { MailReach } from './reach.js'
import { checkedBody, pickedChoice, refuse } from './rules.js'

/*
 * The mailbox (#2633, docs/plans/mail-kinds.md): mail between parties, each an ask, an answer or a note, a reply naming the one mail
 * it is said to, and choices an answer picks by number. An ask's mark is per recipient: that recipient's answer or `handled` by either
 * side takes it off. Nothing here is work: no task, no report, no turn.
 *
 * It holds the rules and the facts; what an agent reads is the MCP module's (`MailTexts`, tools/mail-texts.ts). A refusal is
 * thrown as `MailRefused` with its facts, for the caller to put in words.
 */

const refused = (r: Refusal): MailRefused => new MailRefused(r)

export class Mailbox {
  private readonly ulids: UlidMaker
  private readonly changes: MailChanges
  /** A party that goes and one that takes over (§7.7): a handoff, the Assistant's role, and on a machine a hub's handoff */
  readonly handoffs: Handoffs
  /** The replies a reader owes: reminders, and what its stop or archiving settles */
  readonly owed: OwedReplies
  /** What a reader reads: a mail, its unread mail, a search, and how it names parties */
  readonly reads: MailReads

  /** Centralu's words about mail (`MailTexts`), for the parts of the mail module that write a notice */
  get texts(): MailTexts {
    return this.opts.texts
  }

  constructor(
    private readonly records: MailStore,
    private readonly reach: MailReach,
    private readonly opts: {
      hostId: string
      texts: MailTexts
      now?: () => number
      ids?: UlidMaker
      /** The session that took over from a gone one by a handoff, by address; null when none */
      heirOf?: (address: string) => string | null
      /** The Assistant's address, or null while there is none: only the Assistant reads the Assistant's mail */
      assistant: () => string | null
    },
  ) {
    this.ulids = opts.ids ?? new UlidMaker()
    this.changes = new MailChanges((fn) => records.transaction(fn))
    this.handoffs = new Handoffs({
      records, reach, now: () => this.now(), run: (fn) => this.run(fn), centralu: (to, n) => this.centralu(to, n), across: (a) => this.across(a),
    })
    this.reads = new MailReads({ records, reach, now: () => this.now(), assistant: opts.assistant })
    this.owed = new OwedReplies({
      records, texts: opts.texts, now: () => this.now(), run: (fn) => this.run(fn), changed: (m, to) => this.changed(m, to),
      item: (m, reader) => this.reads.item(m, reader), view: (reader) => this.reads.view(reader), notice: (to, body) => this.notice(to, { body, facts: {} }),
    })
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now()
  }

  sessionAddress(sessionId: string): string {
    return sessionAddress(this.opts.hostId, sessionId)
  }

  /** A session's name, or its shown id while the host gives none (`MailReach.labelOf`) */
  labelOf(address: string): string {
    return this.reach.labelOf(address)
  }

  /** The id a tool prints for an address (`MailReach.shownId`) */
  shownId(address: string): string {
    return this.reach.shownId(address)
  }

  /** Hears every change once it has committed: a message written, and who it is for. A listener that throws is said on stderr */
  onChange(listener: (c: MailChange) => void): () => void {
    return this.changes.onChange(listener)
  }

  private run<T>(fn: () => T): T {
    return this.changes.run(fn)
  }

  /** A new message id of this host's, for a message another host writes first (`MailAcross.send`) */
  mintId(): string {
    return messageIdOf(this.opts.hostId, this.ulids.next(this.now()))
  }

  /**
   * The sender's copy of a message another host took (docs/plans/linked-mail.md §6): written only once that host answered with the message's
   * id, under the same id, so a reply there and here names one message. Its one row is the foreign recipient's, delivered at hand-over; the
   * recipient's host pushes what becomes of it (`MailMoves.mergeAcross`, as `records.moves`). What it ends here is `answeredAcross`'s.
   */
  sentAcross(sender: string, input: { id: string; to: string; text: string; needsReply: boolean; replyTo?: string; subject?: string; choices?: MailChoices }): MailRow {
    return this.run(() => {
      const now = this.now()
      const target = input.replyTo === undefined ? undefined : this.records.messages.message(input.replyTo)
      return this.put(
        { id: input.id, sender, body: input.text, needsReply: input.needsReply, replyTo: target?.id ?? null, createdAt: now, kind: 'message', origin: 'mail', facts: {}, subject: input.subject ?? null, choices: input.choices ?? null },
        [this.row(input.to, { dueAt: now, deliveredAt: now })],
      )
    })
  }

  /**
   * An answer another host took, which that host said ended ask `askId` there (docs/plans/mail-kinds.md §5 `ended`; an older host says nothing,
   * and ended it): it ends the sender's own row of the ask here, and the sender's asks under it (rule 3). Only once the other side answered, so
   * an answer that raced a withdrawal there is a note on both sides
   */
  answeredAcross(sender: string, answerId: string, askId: string): { ended: MailRow | null; withdrawn: MailRow[] } {
    return this.run(() => {
      const now = this.now()
      const ask = this.records.messages.message(askId)
      const ended = ask && this.records.replies.answer(ask.id, sender, now, answerId) ? ask : null
      return { ended, withdrawn: ended ? this.withdrawUnder(sender, ended.id, now) : [] }
    })
  }

  /** A notice from Centralu. Undefined when its `dedupeKey` was used already. `delivered`: written delivered and read, as the caller puts it into the receiver itself */
  notice(recipient: string, input: { body: string; facts: MailFacts; dedupeKey?: string; delivered?: boolean }): MailRow | undefined {
    const stored = this.run(() => this.centralu(recipient, { kind: 'notice', ...input }))
    return stored.duplicate ? undefined : stored
  }

  /** Something the Inbox shows changed that is no message: the listeners hear an empty change for the person */
  announce(rootId = ''): void {
    this.changes.emit({ messageId: '', rootId, recipients: [PERSON] })
  }

  sweep(): { messages: number } {
    return this.records.messages.sweep(this.now())
  }

  /** A message stored for its recipients; the change is queued for the listeners. A missing reply target is the sender's `unknown_message` */
  private put(mail: Partial<NewMail> & Pick<NewMail, 'sender' | 'kind' | 'body' | 'origin'>, rows: NewRecipient[]): StoredMail {
    const now = this.now()
    let stored: StoredMail
    try {
      stored = this.records.messages.insert(
        { id: messageIdOf(this.opts.hostId, this.ulids.next(now)), senderProject: this.reach.projectOf(mail.sender), needsReply: false, replyTo: null, causeId: null, depth: 0, urgent: false, facts: {}, choices: null, subject: null, dedupeKey: null, legacyThread: null, createdAt: now, ...mail },
        rows,
      )
    } catch (e) {
      if (this.records.messages.isTargetMissing(e)) throw refuse('unknown_message', this.opts.texts.unknownMessage(e.replyTo))
      throw e
    }
    if (!stored.duplicate) this.changes.queue({ messageId: stored.id, rootId: stored.rootId, recipients: rows.map((r) => r.recipient), arrived: true })
    return stored
  }

  private changed(m: Pick<MailRow, 'id' | 'rootId'>, recipients: readonly string[]): void {
    this.changes.queue({ messageId: m.id, rootId: m.rootId, recipients: [...recipients] })
  }

  private row(recipient: string, over: Partial<NewRecipient> & Pick<NewRecipient, 'dueAt'>): NewRecipient {
    return { recipient, recipientProject: this.reach.projectOf(recipient), ...over }
  }

  /** A message from Centralu to `recipient`. `delivered` writes it already delivered and read */
  private centralu(recipient: string, m: { kind: MailKind; body: string; facts: MailFacts; dedupeKey?: string; replyTo?: string; delivered?: boolean }): StoredMail {
    const now = this.now()
    return this.put(
      { sender: CENTRALU, kind: m.kind, body: m.body, facts: m.facts, dedupeKey: m.dedupeKey ?? null, replyTo: m.replyTo ?? null, origin: 'centralu' },
      [this.row(recipient, { dueAt: now, ...(m.delivered ? { deliveredAt: now, readAt: now } : {}) })],
    )
  }

  /** Whether an address is a session on another computer: another host's, or on a hub a linked machine's (`<machine>.<id>`) */
  private across(address: string): boolean {
    const p = parseAddress(address)
    return p?.kind === 'session' && (p.host !== this.opts.hostId || p.sessionId.includes('.'))
  }

  /** A new mail from `from` (a session, the person writing from a hub, or an app) to one party */
  send(from: string, input: { to: string; text: string; needsReply: boolean; choices?: readonly string[]; id?: string; via?: string }): StoredMail {
    const choices = input.choices && input.choices.length > 0 ? [...input.choices] : null
    const text = checkedBody(input.text)
    const to = this.writable(from, input.to)
    return this.run(() => {
      const now = this.now()
      return this.put(
        { ...(input.id ? { id: input.id } : {}), sender: from, kind: 'message', body: text, needsReply: input.needsReply, choices, origin: senderKind(from) === 'person' ? 'person' : senderKind(from) === 'app' ? 'app' : 'mail' },
        [this.row(to, { dueAt: now, ...(input.via ? { via: input.via } : {}) })],
      )
    })
  }

  /**
   * What a reply from `from` to mail `mailId` is, before it is written here or sent to another computer (docs/plans/mail-kinds.md §2.2): the
   * mail it is said to and its other side; for an answer, the ask the walk stopped at (`ends`: null when it goes as a note, nothing there
   * waiting) and the choice it picks there, whose words are the text when it gives none; `wire`: the fields it is stored and sent with
   */
  replyOf(from: string, input: ReplyInput): { target: MailRow; other: string; ends: MailRow | null; text: string; choice?: { n: number; text: string }; wire: ReplyWire } {
    const target = this.own(from, input.mailId)
    if (target.sender === CENTRALU) throw refused({ why: 'notice', mailId: target.id })
    const other = target.sender === from ? (this.records.messages.recipients(target.id)[0]?.recipient ?? null) : target.sender
    if (other === null) throw refused({ why: 'unknown_message', mailId: target.id })
    const asks = input.kind === 'ask'
    if (input.kind !== 'answer') {
      const choices = asks && input.choices?.length ? { choices: [...input.choices] } : {}
      return { target, other, ends: null, text: checkedBody(input.text ?? ''), wire: { needsReply: asks, replyTo: target.id, ends: false, ...choices } }
    }
    const walked = answerTarget(this.records, from, target)
    const picked = pickedChoice(walked?.ask, target.id, input.choice)
    const text = checkedBody(input.text?.trim() ? input.text : (picked?.text ?? ''))
    const ends = walked?.ends ? walked.ask : null
    const choice = picked && ends ? picked : undefined
    return { target, other, ends, text, ...(choice ? { choice } : {}), wire: { needsReply: false, replyTo: ends?.id ?? target.id, ends: ends !== null, ...(choice ? { choice: choice.n } : {}) } }
  }

  /**
   * A reply to mail `mailId` the caller sent or was sent, of its kind (§2.2): it goes to the other side (the sender, or the one it was sent
   * to), or to the session that took over from it. An answer ends the ask `replyOf` found, and the caller's own asks under it; an ask or a
   * note ends nothing. An app takes only an answer
   */
  reply(from: string, input: ReplyInput & { id?: string }): { message: StoredMail; answers: MailRow; to: string; ended: MailRow | null; withdrawn: MailRow[] } {
    const r = this.replyOf(from, input)
    const app = senderKind(r.other) === 'app'
    if (app && input.kind !== 'answer') throw refused({ why: 'app_takes_answers' })
    // An app takes no delivery: it reads the answers to its mail itself (docs/agent-host/tool-profiles.md "Mail")
    const to = app ? r.other : this.writable(from, this.heir(r.other))
    return this.run(() => {
      const now = this.now()
      const message = this.put(
        {
          ...(input.id ? { id: input.id } : {}),
          sender: from, kind: 'message', body: r.text, needsReply: r.wire.needsReply, replyTo: r.wire.replyTo, facts: r.choice ? { choice: r.choice } : {},
          choices: r.wire.choices ?? null, origin: senderKind(from) === 'person' ? 'person' : 'mail',
        },
        [this.row(to, app ? { dueAt: now, deliveredAt: now, readAt: now } : { dueAt: now })],
      )
      const ended = r.ends && this.records.replies.answer(r.ends.id, from, now, message.id) ? r.ends : null
      return { message, answers: r.target, to, ended, withdrawn: ended ? this.withdrawUnder(from, ended.id, now) : [] }
    })
  }

  /** Rule 3: `answerer`'s own open asks under the ask its answer ended are withdrawn with it, as its `handled` withdraws one */
  private withdrawUnder(answerer: string, ended: string, now: number): MailRow[] {
    const withdrawn: MailRow[] = []
    for (const q of asksUnder(this.records, answerer, ended)) if (this.withdraw(q, now).length) withdrawn.push(q)
    return withdrawn
  }

  /** The sender takes its ask back from everyone who has not settled it: the recipients it was withdrawn from */
  private withdraw(m: MailRow, now: number): string[] {
    const open = m.needsReply ? this.records.messages.recipients(m.id).filter((r) => r.settled === null).map((r) => r.recipient) : []
    if (open.length === 0 || this.records.replies.settle(m.id, 'all', 'withdrawn', now) === 0) return []
    this.changed(m, open)
    return open
  }

  /** `handled` on mail the caller was sent (it needs nothing from it: its sender is told) or sent (it waits for no answer: nobody is told) */
  handled(by: string, mailId: string): Handled {
    const m = this.own(by, mailId)
    return this.run(() => {
      const now = this.now()
      if (m.sender === by) {
        const open = this.withdraw(m, now)
        return open.length ? { how: 'withdrawn', mail: m, from: open } : { how: 'already', mail: m }
      }
      const row = this.records.messages.recipient(m.id, by)
      if (!m.needsReply || !owes(row)) return { how: 'already', mail: m }
      this.records.replies.settle(m.id, by, 'done', now)
      this.changed(m, [by])
      this.owed.toldSender(m, { why: 'receiver' }, (who) => this.opts.texts.handledWithoutReply(m, isPerson(by) ? null : who), by)
      return { how: 'done', mail: m }
    })
  }

  /** The mail waiting to go to `recipient` now, oldest first: all of it goes in one input (docs/agent-host/tool-profiles.md "Mail") */
  pending(recipient: string): ReaderMail[] {
    return this.records
      .delivery.pendingFor(recipient, this.now())
      .map(({ message }) => this.reads.item(message, recipient))
  }

  /** The input that gives `items` to `recipient`: its words, and which mails it gives whole (one mail alone is read by it) */
  input(recipient: string, items: readonly ReaderMail[]): { text: string; whole: string[] } {
    return { text: this.opts.texts.delivered(items, this.reads.view(recipient)), whole: items.length === 1 ? items.map((i) => i.message.id) : [] }
  }

  /** The reader took `ids` in: delivered, and read when given whole */
  delivered(recipient: string, ids: readonly string[], whole: readonly string[], at: number): void {
    this.run(() => {
      this.records.delivery.markDelivered(recipient, ids, at, null)
      if (whole.length > 0) this.records.delivery.markRead(recipient, whole, at)
    })
  }

  /** The address a mail to `to` goes to, or the refusal: the party must take mail, and a session in a project the person does not trust takes none */
  private writable(from: string, to: string): string {
    const why = this.reach.mayWrite(from, to)
    if (why !== null) throw refused({ why: 'cannot_write', to, reason: why === 'gone' || why === 'elsewhere' || why === 'bad_address' ? why : 'not_allowed' })
    const project = this.reach.projectOf(to)
    if (project !== null && this.reach.untrusted(project)) throw refused({ why: 'untrusted', to, projectName: this.reach.projectLabel(project) })
    return to
  }

  /** The session that took over from a gone one, or the party itself */
  private heir(address: string): string {
    return this.reach.gone(address) ? (this.opts.heirOf?.(address) ?? address) : address
  }

  /** Mail the caller sent or was sent; anything else is not there for it */
  private own(by: string, mailId: string): MailRow {
    const m = this.records.messages.message(mailId.trim())
    if (!m) throw refused({ why: 'unknown_message', mailId })
    if (m.sender !== by && !this.records.messages.recipient(m.id, by)) throw refused({ why: 'not_yours', mailId })
    return m
  }
}
