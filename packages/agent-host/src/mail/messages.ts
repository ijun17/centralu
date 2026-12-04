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
  type StoredMail,
} from '../dev-services/store/mailbox.js'
import { CENTRALU, PERSON, parseAddress, sessionAddress } from './address.js'
import { Handoffs } from './handoff.js'
import { UlidMaker, messageIdOf } from './ids.js'
import type { MailReach } from './reach.js'
import { REFUSAL_TEXT, refuse } from './rules.js'

/*
 * The mail's writer (#1684): it stores messages over `MailboxRecords` in units of work whose changes its listeners hear once they commit,
 * and writes Centralu's notices. The rules of who sends what are the mailbox's (mail/mailbox.ts); what crosses a link is `MailAcross`'s,
 * which writes its copies here.
 */

/** `arrived`: the message itself is new, not a change to one already stored (what the person's OS notification is raised for, #1630) */
export type MailChange = { messageId: string; rootId: string; recipients: string[]; arrived?: true }

export type DelegationOrigin = 'start_agent' | 'agent_session' | 'send_to_session' | 'create_session' | 'ask_project' | 'script'
/** Work given a session on another computer, as it crosses (`MailAcross.sendTask`) and its copy here keeps it */
export type TaskAcross = { origin: DelegationOrigin; note?: true; forPerson?: true }

/** How long a chain's subject is, stored (`mail.subject`) or made from its words (`MailPerson`) */
export const SUBJECT_CHARS = 80

export class MessageService {
  private readonly now: () => number
  private readonly ulids: UlidMaker
  private readonly listeners = createListeners<MailChange>((e) => console.error(`[mail] a listener failed: ${errorMessage(e)}`))
  private queued: MailChange[] = []
  private running = false
  /** A party that goes and one that takes over (§7.7): a handoff, the Assistant's role, and on a machine a hub's handoff */
  readonly handoffs: Handoffs

  constructor(
    private readonly records: MailboxRecords,
    private readonly reach: MailReach,
    private readonly opts: { hostId: string; now?: () => number; ids?: UlidMaker },
  ) {
    this.now = opts.now ?? Date.now
    this.ulids = opts.ids ?? new UlidMaker()
    this.handoffs = new Handoffs({
      records, reach, now: this.now, run: (fn) => this.run(fn), put: (m, rows) => this.put(m, rows), row: (to, over) => this.row(to, over),
      notice: (to, n) => this.notice(to, n), centralu: (to, n) => this.centralu(to, n), labelOf: (a) => this.labelOf(a), shownId: (a) => this.shownId(a), across: (a) => this.across(a),
    })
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

  /** The writes `Mailbox` makes through this service: one unit of work, a message stored with its rows, a row, and a change to a stored message's rows */
  readonly writes = {
    run: <T>(fn: () => T): T => this.run(fn),
    put: (mail: Partial<NewMail> & Pick<NewMail, 'sender' | 'kind' | 'body' | 'origin'>, rows: NewRecipient[]): StoredMail => this.put(mail, rows),
    row: (recipient: string, over: Partial<NewRecipient> & Pick<NewRecipient, 'dueAt'>): NewRecipient => this.row(recipient, over),
    changed: (m: Pick<MailRow, 'id' | 'rootId'>, recipients: readonly string[]): void => this.changed(m, recipients),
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
  notice(recipient: string, input: { body: string; facts: MailFacts; dedupeKey: string; delivered?: boolean }): MailRow | undefined {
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
      if (e instanceof MailTargetMissing) throw refuse('unknown_message', REFUSAL_TEXT.unknown_message(e.replyTo))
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
  private centralu(recipient: string, m: { kind: MailKind; body: string; facts: MailFacts; dedupeKey: string; replyTo?: string; delivered?: boolean }): StoredMail {
    if (m.body.trim() === '') throw refuse('empty', 'a notice says something')
    const now = this.now()
    return this.put(
      { sender: CENTRALU, kind: m.kind, body: m.body, facts: m.facts, dedupeKey: m.dedupeKey, replyTo: m.replyTo ?? null, origin: 'centralu' },
      [this.row(recipient, { dueAt: now, ...(m.delivered ? { deliveredAt: now, readAt: now } : {}) })],
    )
  }

  /** Whether an address is a session on another computer: another host's, or on a hub a linked machine's (`<machine>.<id>`) */
  private across(address: string): boolean {
    const p = parseAddress(address)
    return p?.kind === 'session' && (p.host !== this.opts.hostId || p.sessionId.includes('.'))
  }
}
