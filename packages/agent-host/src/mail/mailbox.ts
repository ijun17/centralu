import { createListeners } from '@cc/common'
import { errorMessage, type MailChoices } from '@cc/protocol'
import {
  LINK_HOLD,
  MailTargetMissing,
  type MailFacts,
  type MailKind,
  type MailRow,
  type MailboxRecords,
  type NewMail,
  type NewRecipient,
  type RecipientRow,
  type StoredMail,
} from '../dev-services/store/mailbox.js'
import { CENTRALU, PERSON, isPerson, parseAddress, senderKind, sessionAddress } from './address.js'
import { Handoffs } from './handoff.js'
import { UlidMaker, messageIdOf } from './ids.js'
import type { MailReach } from './reach.js'
import { shortId } from '../session-ref.js'
import { find } from '../find.js'
import { refuse } from './rules.js'

/*
 * The mailbox (#2633, docs/agent-host/tool-profiles.md "Mail"): mail between parties, each one needing a reply or not, a reply
 * naming the one mail it answers, and choices a reply picks by number. A mail's "needs reply" mark is per recipient: a reply
 * from that recipient or `handled` by either side takes it off. Nothing here is work: no task, no report, no turn.
 *
 * It holds the rules and the facts; what an agent reads is the MCP module's (`MailTexts`, tools/mail-tool.ts). A refusal is
 * thrown as `MailRefused` with its facts, for the caller to put in words.
 */

/** `arrived`: the message itself is new, not a change to one already stored (what the person's OS notification is raised for, #1630) */
export type MailChange = { messageId: string; rootId: string; recipients: string[]; arrived?: true }

export type DelegationOrigin = 'start_agent' | 'agent_session' | 'send_to_session' | 'create_session' | 'ask_project' | 'script'
/** Work given a session on another computer, as it crosses (`MailAcross.sendTask`) and its copy here keeps it */
export type TaskAcross = { origin: DelegationOrigin; note?: true; forPerson?: true }

/** How long a chain's subject is, stored (`mail.subject`) or made from its words (`MailPerson`) */
export const SUBJECT_CHARS = 80

/** The words a mail's body may have, as a read delivers them (`deliveredChars`): the read limit (20,000) less what Centralu adds around it */
export const BODY_CHARS = 19_000

/**
 * How long the sender's words are as a read delivers them (design §5.3 "크기 상한"): each line quoted under "> " (tools/answer.ts
 * `quote`), and each choice on a numbered line of its own, so a body of many short lines cannot pass the read limit
 */
export function deliveredChars(text: string, choices?: readonly string[] | null): number {
  return text.length + 2 * text.split('\n').length + (choices ?? []).reduce((n, c) => n + c.length + 5, 0)
}

/** How a reader names parties: its address, each party's name and the id it writes it with (null for the person), and the mail a reply answers (W8 quotes its first line) */
export type MailView = { me: string; party(address: string): { name: string; id: string } | null; message(id: string): MailRow | null }

/** Why a session that owed replies stopped answering them (W19) */
export type StopReason =
  | { why: 'person' }
  | { why: 'error'; error: string }
  | { why: 'limit' }
  | { why: 'archived' }
  | { why: 'deleted' }
  /** A session stopped it: `by` its address; `you` when the sender told is that session (provisional, owner question Q3) */
  | { why: 'stoppedBy'; by: string; you?: boolean }

/** How the person closes a chain: Mark done is `finished`, Drop is `dropped` */
export type CloseOutcome = 'finished' | 'failed' | 'stopped' | 'dropped'

/** What Centralu says to an agent about mail, in the MCP module's words (docs/agent-host/tool-profiles.md "Mail"); the mailbox gives the facts */
export type MailTexts = {
  /** What a session whose work the person closed is told: what the person did, and the ids of what it asked that were withdrawn */
  chainClosed(root: string, outcome: CloseOutcome, ids: readonly string[]): string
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
  /** `by`, the sender of `mail`, was archived without a handoff, so its mail was withdrawn (design §12) */
  senderArchived(mail: MailRow, by: { name: string; id: string }): string
  /** A reply whose `id` this host does not keep, refused as `unknown_message` */
  unknownMessage(id: string): string
  /** The sender's mail held for its link longer than `holdMs` when the link is back: each with its id, recipient's name and body */
  heldTooLong(held: readonly { id: string; to: string; body: string }[], holdMs: number): string
}

/** Why a call was refused, as facts: the MCP module says each in its words */
export type Refusal =
  | { why: 'unknown_message'; mailId: string }
  | { why: 'not_yours'; mailId: string }
  | { why: 'notice'; mailId: string }
  | { why: 'choice_needed'; mailId: string; choices: MailChoices; given?: number }
  | { why: 'no_choices'; mailId: string }
  | { why: 'choice_zero_text' }
  | { why: 'too_long'; limit: number }
  | { why: 'untrusted'; to: string; projectName: string }
  | { why: 'cannot_write'; to: string; reason: 'gone' | 'not_allowed' | 'elsewhere' | 'bad_address' }
  | { why: 'assistant_mail' }
  /** `app`: the id of the app that started the caller, which takes no new mail (W22) */
  | { why: 'no_parent'; app: string | null }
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
/** `read` with a mail id: the mail, the one it answers, and its replies, oldest first (design §3 read) */
export type MailRead = { mail: MailItem; answers: MailItem | null; replies: MailItem[] }
/** `handled`: on mail sent to the caller, `done`; on its own, `withdrawn` (the recipients still owing a reply); `already` when nothing was open */
export type Handled = { how: 'done'; mail: MailRow } | { how: 'withdrawn'; mail: MailRow; from: string[] } | { how: 'already'; mail: MailRow }
/** `find`'s filters, as the mailbox reads them: `party` an address, `since` a time */
export type MailQuery = { words?: readonly string[]; since?: number; unanswered?: 'by me' | 'by them'; party?: string }

export class Mailbox {
  private readonly ulids: UlidMaker
  private readonly listeners = createListeners<MailChange>((e) => console.error(`[mail] a listener failed: ${errorMessage(e)}`))
  private queued: MailChange[] = []
  private running = false
  /** A party that goes and one that takes over (§7.7): a handoff, the Assistant's role, and on a machine a hub's handoff */
  readonly handoffs: Handoffs

  /** Centralu's words about mail (`MailTexts`), for the parts of the mail module that write a notice */
  get texts(): MailTexts {
    return this.opts.texts
  }

  constructor(
    private readonly records: MailboxRecords,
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
    this.handoffs = new Handoffs({
      records, reach, now: () => this.now(), run: (fn) => this.run(fn), centralu: (to, n) => this.centralu(to, n), across: (a) => this.across(a),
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
    return this.listeners.add(listener)
  }

  /** One unit of work; what it queued for the listeners goes out once it has committed, and is dropped if it did not */
  private run<T>(fn: () => T): T {
    if (this.running) return fn()
    this.running = true
    this.queued = []
    let result: T
    try {
      result = this.records.transaction(fn)
    } catch (e) {
      this.queued = []
      throw e
    } finally {
      this.running = false
    }
    const merged = new Map<string, MailChange>()
    for (const c of this.queued) {
      const kept = merged.get(c.messageId)
      merged.set(c.messageId, kept ? { ...kept, ...c, recipients: [...new Set([...kept.recipients, ...c.recipients])], ...(kept.arrived ? { arrived: true } : {}) } : c)
    }
    this.queued = []
    for (const c of merged.values()) this.listeners.emit(c)
    return result
  }


  /** A new message id of this host's, for a message another host writes first (`MailAcross.send`) */
  mintId(): string {
    return messageIdOf(this.opts.hostId, this.ulids.next(this.now()))
  }

  /**
   * The sender's copy of a message another host took (docs/plans/linked-mail.md §6): written only once that host answered with the message's
   * id, under the same id, so a reply there and here names one message. Its one row is the foreign recipient's, delivered at hand-over; the
   * recipient's host pushes what becomes of it (`MailboxRecords.mergeAcross`). A reply takes the sender's own mark off what it answers.
   * `held`: written while its link is down (§12), its row undelivered until `heldWent`
   */
  sentAcross(
    sender: string,
    input: { id: string; to: string; text: string; needsReply: boolean; replyTo?: string; subject?: string; choices?: MailChoices; task?: TaskAcross; held?: true },
  ): MailRow {
    return this.run(() => {
      const now = this.now()
      const target = input.replyTo === undefined ? undefined : this.records.message(input.replyTo)
      // Work given across a link before #2633 is a task here as there; the machine's report on it answers this copy
      const work = input.task ? { kind: input.task.note ? ('message' as const) : ('task' as const), origin: input.task.origin } : { kind: 'message' as const, origin: 'mail' as const }
      const facts: MailFacts = input.task?.forPerson ? { hubAssistant: true } : {}
      const stored = this.put(
        { id: input.id, sender, body: input.text, needsReply: input.needsReply, replyTo: target?.id ?? null, createdAt: now, ...work, facts, subject: input.subject ?? null, choices: input.choices ?? null },
        [this.row(input.to, input.held ? { dueAt: now, held: LINK_HOLD } : { dueAt: now, deliveredAt: now })],
      )
      if (!input.held) this.settleAnswered(sender, stored)
      return stored
    })
  }

  /** Mail across held for its link (`sentAcross` with `held`) went: its row delivered, the hold let go, and what it answers settled */
  heldWent(m: MailRow, to: string): void {
    this.run(() => {
      const now = this.now()
      this.records.markDelivered(to, [m.id], now, null)
      this.records.hold(to, [m.id], null)
      this.settleAnswered(m.sender, m)
    })
  }

  /** A notice from Centralu. Undefined when its `dedupeKey` was used already. `delivered`: written delivered and read, as the caller puts it into the receiver itself */
  notice(recipient: string, input: { body: string; facts: MailFacts; dedupeKey?: string; delivered?: boolean }): MailRow | undefined {
    const stored = this.run(() => this.centralu(recipient, { kind: 'notice', ...input }))
    return stored.duplicate ? undefined : stored
  }

  /** Something the Inbox shows changed that is no message: the listeners hear an empty change for the person */
  announce(rootId = ''): void {
    this.listeners.emit({ messageId: '', rootId, recipients: [PERSON] })
  }

  sweep(): { messages: number } {
    return this.records.sweep(this.now())
  }

  /** The sender's own mark on what `m` replies to comes off: it answered that mail */
  private settleAnswered(sender: string, m: MailRow): void {
    const target = m.replyTo === null ? undefined : this.records.message(m.replyTo)
    if (target?.needsReply && this.records.recipient(target.id, sender)) this.records.settle(target.id, sender, 'answered', this.now(), m.id)
  }

  /** A message stored for its recipients; the change is queued for the listeners. A missing reply target is the sender's `unknown_message` */
  private put(mail: Partial<NewMail> & Pick<NewMail, 'sender' | 'kind' | 'body' | 'origin'>, rows: NewRecipient[]): StoredMail {
    const now = this.now()
    let stored: StoredMail
    try {
      stored = this.records.insert(
        { id: messageIdOf(this.opts.hostId, this.ulids.next(now)), senderProject: this.reach.projectOf(mail.sender), needsReply: false, replyTo: null, causeId: null, depth: 0, urgent: false, facts: {}, choices: null, subject: null, dedupeKey: null, legacyThread: null, createdAt: now, ...mail },
        rows,
      )
    } catch (e) {
      if (e instanceof MailTargetMissing) throw refuse('unknown_message', this.opts.texts.unknownMessage(e.replyTo))
      throw e
    }
    if (!stored.duplicate) this.queued.push({ messageId: stored.id, rootId: stored.rootId, recipients: rows.map((r) => r.recipient), arrived: true })
    return stored
  }

  private changed(m: Pick<MailRow, 'id' | 'rootId'>, recipients: readonly string[]): void {
    this.queued.push({ messageId: m.id, rootId: m.rootId, recipients: [...recipients] })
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
    const text = checkedText(input.text, choices)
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
   * A reply to mail `mailId` the caller sent or was sent: it goes to the other side (the sender, or the one it was sent to), or to
   * the session that took over from it, and always takes that mail's mark off (design §5.1). Mail with choices needs one picked
   */
  reply(from: string, input: { mailId: string; text: string; choice?: number; id?: string }): { message: StoredMail; answers: MailRow; to: string } {
    const target = this.own(from, input.mailId)
    if (target.sender === CENTRALU) throw refused({ why: 'notice', mailId: target.id })
    const choice = pickedChoice(target, input.choice, input.text)
    const text = checkedText(input.text)
    const other = target.sender === from ? (this.records.recipients(target.id)[0]?.recipient ?? null) : target.sender
    if (other === null) throw refused({ why: 'unknown_message', mailId: target.id })
    const app = senderKind(other) === 'app'
    // An app takes no delivery: it reads the replies to its mail itself (docs/agent-host/tool-profiles.md "Mail")
    const to = app ? other : this.writable(from, this.heir(other))
    return this.run(() => {
      const now = this.now()
      const facts: MailFacts = choice ? { choice } : {}
      const message = this.put(
        { ...(input.id ? { id: input.id } : {}), sender: from, kind: 'message', body: text, needsReply: false, replyTo: target.id, facts, origin: senderKind(from) === 'person' ? 'person' : 'mail' },
        [this.row(to, app ? { dueAt: now, deliveredAt: now, readAt: now } : { dueAt: now })],
      )
      this.records.settle(target.id, target.sender === from ? 'all' : from, 'answered', now, message.id)
      return { message, answers: target, to }
    })
  }

  /** `handled` on mail the caller was sent (it needs nothing from it: its sender is told) or sent (it waits for no answer: nobody is told) */
  handled(by: string, mailId: string): Handled {
    const m = this.own(by, mailId)
    return this.run(() => {
      const now = this.now()
      if (m.sender === by) {
        const open = this.records.recipients(m.id).filter((r) => m.needsReply && r.settled === null).map((r) => r.recipient)
        if (open.length === 0) return { how: 'already', mail: m }
        this.records.settle(m.id, 'all', 'withdrawn', now)
        this.changed(m, open)
        return { how: 'withdrawn', mail: m, from: open }
      }
      const row = this.records.recipient(m.id, by)
      if (!m.needsReply || !row || row.settled !== null || row.answerId !== null) return { how: 'already', mail: m }
      this.records.settle(m.id, by, 'done', now)
      this.changed(m, [by])
      this.noticeAbout(m.sender, (who) => this.opts.texts.handledWithoutReply(m, isPerson(by) ? null : who), by)
      return { how: 'done', mail: m }
    })
  }

  /** `read` with a mail id: that mail, what it answers and its replies, as the reader may read them; the mail is marked read when it was sent it */
  read(reader: string, mailId: string): MailRead {
    const m = this.readable(reader, mailId)
    const item = (x: MailRow) => this.item(x, reader)
    const answered = m.replyTo === null ? undefined : this.records.message(m.replyTo)
    const answers = answered && this.mayRead(reader, answered) ? item(answered) : null
    const replies = this.records.repliesTo(m.id).filter((x) => this.mayRead(reader, x)).map(item)
    if (this.records.recipient(m.id, reader)) this.records.markRead(reader, [m.id], this.now())
    return { mail: item(m), answers, replies }
  }

  /**
   * `read` with no id: the reader's unread mail, oldest first, as many as `fits` one read (the first always), marked read; `more`: how
   * many are left unread. `fits` is the tool's, which words them: what counts is the whole text it delivers (design §5.3)
   */
  unread(reader: string, fits: (items: readonly MailItem[]) => boolean): { items: MailItem[]; more: number } {
    const all = this.records.unreadFor(reader)
    const items: MailItem[] = []
    for (const { message } of all) {
      const next = this.item(message, reader)
      if (items.length > 0 && !fits([...items, next])) break
      items.push(next)
    }
    this.records.markRead(reader, items.map((i) => i.message.id), this.now())
    return { items, more: all.length - items.length }
  }

  /**
   * `find`: mail the reader may read, newest first. With no filter: its unread mail and the mail waiting for its reply. Words are the
   * one search (find.ts): each string matched whole, the mail more of them match first
   */
  find(reader: string, q: MailQuery): MailItem[] {
    const assistant = this.opts.assistant()
    if (q.party !== undefined && q.party === assistant && reader !== assistant) throw refused({ why: 'assistant_mail' })
    const hidden = reader === assistant || assistant === null ? undefined : assistant
    const filtered = q.since !== undefined || q.unanswered !== undefined || q.party !== undefined
    const rows =
      !filtered && !q.words?.length
        ? this.mine(reader)
        : this.records.search({
            party: q.party ?? reader,
            ...(hidden ? { hidden } : {}),
            ...(q.since !== undefined ? { since: q.since } : {}),
            ...(q.unanswered === 'by me' ? { unansweredBy: reader } : q.unanswered === 'by them' ? { unansweredFrom: reader } : {}),
          })
    const ranked = q.words?.length ? find(q.words, rows, (m) => [m.body, this.reach.labelOf(m.sender, reader)]) : rows
    return ranked.map((m) => this.item(m, reader))
  }

  /** The reader's unread mail and the mail waiting for its reply, newest first */
  private mine(reader: string): MailRow[] {
    const unread = this.records.unreadFor(reader).map((p) => p.message)
    const owed = this.records.search({ unansweredBy: reader })
    const seen = new Set<string>()
    return [...unread, ...owed]
      .filter((m) => !seen.has(m.id) && seen.add(m.id))
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
  }

  /** How `reader` names parties, for the words given to it */
  view(reader: string): MailView {
    return {
      me: reader,
      party: (address) => (isPerson(address) ? null : { name: this.reach.labelOf(address, reader), id: shortId(this.reach.shownId(address, reader)) }),
      message: (id) => this.records.message(id) ?? null,
    }
  }

  /** The mail waiting to go to `recipient` now, oldest first: all of it goes in one input (docs/agent-host/tool-profiles.md "Mail") */
  pending(recipient: string): MailItem[] {
    return this.records
      .pendingFor(recipient, this.now())
      .map(({ message }) => this.item(message, recipient))
  }

  /** The input that gives `items` to `recipient`: its words, and which mails it gives whole (one mail alone is read by it) */
  input(recipient: string, items: readonly MailItem[]): { text: string; whole: string[] } {
    return { text: this.opts.texts.delivered(items, this.view(recipient)), whole: items.length === 1 ? items.map((i) => i.message.id) : [] }
  }

  /** The reader took `ids` in: delivered, and read when given whole */
  delivered(recipient: string, ids: readonly string[], whole: readonly string[], at: number): void {
    this.run(() => {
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

  /** W17's words for these rows */
  reminderText(recipient: string, rows: readonly { item: MailItem }[]): string {
    return this.opts.texts.reminder(rows.map((r) => r.item), this.view(recipient))
  }

  /** The reminder naming these rows was given: each counts as reminded once more */
  reminded(recipient: string, rows: readonly { row: RecipientRow }[]): void {
    const now = this.now()
    this.run(() => {
      for (const { row } of rows) this.records.countReminder(row.messageId, recipient, now)
    })
  }

  /** Two reminders went unanswered: the mail is marked handled for its reader, and its sender told (W18) */
  handledAfterReminders(recipient: string, row: RecipientRow): void {
    const m = this.records.message(row.messageId)
    if (!m) return
    this.run(() => {
      if (this.records.settle(m.id, recipient, 'done', this.now()) === 0) return
      this.changed(m, [recipient])
      this.noticeAbout(m.sender, (by) => this.opts.texts.unansweredAfterReminders(m, by), recipient)
    })
  }

  /** `session` stopped or was archived owing replies: each mail it owed one is marked handled for it, and each sender told why (W19) */
  stopped(session: string, reason: StopReason): void {
    this.run(() => {
      for (const row of this.records.owedBy(session)) {
        const m = this.records.message(row.messageId)
        if (!m || this.records.settle(m.id, session, 'done', this.now()) === 0) continue
        this.changed(m, [session])
        const told = reason.why === 'stoppedBy' ? { ...reason, you: m.sender === reason.by } : reason
        this.noticeAbout(m.sender, (by) => this.opts.texts.stoppedWithout(m, by, told), session)
      }
    })
  }

  /** `session` was archived with no session taking over from it: the mail it sent that waits for a reply is withdrawn, and each reader told (design §12) */
  senderArchived(session: string): void {
    this.run(() => {
      for (const m of this.records.search({ unansweredFrom: session })) {
        for (const row of this.records.recipients(m.id)) {
          if (row.settled !== null || this.records.settle(m.id, row.recipient, 'withdrawn', this.now()) === 0) continue
          this.changed(m, [row.recipient])
          this.noticeAbout(row.recipient, (by) => this.opts.texts.senderArchived(m, by), session)
        }
      }
    })
  }

  /** A notice from Centralu to a session `to` about `about`, named as `to` names it; none to the person, an app or another computer's party */
  private noticeAbout(to: string, body: (about: { name: string; id: string }) => string, about: string): void {
    if (parseAddress(to)?.kind !== 'session' || isPerson(to)) return
    const by = this.view(to).party(about) ?? { name: 'the person', id: 'person' }
    this.put({ sender: CENTRALU, kind: 'notice', body: body(by), facts: {}, origin: 'centralu' }, [this.row(to, { dueAt: this.now() })])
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

function checkedText(text: string, choices?: readonly string[] | null): string {
  if (deliveredChars(text, choices) > BODY_CHARS) throw refused({ why: 'too_long', limit: BODY_CHARS })
  return text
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
