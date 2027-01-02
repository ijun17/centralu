import type { MailChoices, MailLater } from '@cc/protocol'
import type {
  MailFacts,
  MailKind,
  MailRow,
  MailStore,
  NewMail,
  NewRecipient,
  StoredMail,
} from '../dev-services/store/mailbox.js'
import { CENTRALU, PERSON, isPerson, ownSessionId, parseAddress, senderKind, sessionAddress } from '../kernel/address.js'
import { Handoffs } from './handoff.js'
import { OwedReplies } from './owed-replies.js'
import type { MailTexts } from './mail-texts.js'
import { MailReads } from './mail-reads.js'
import { MailRefused, type Handled, type ReaderMail, type Refusal, type ReplyInput, type Ending } from './port.js'
import { asksUnder, owes, said, type Said } from './answers.js'
import { UlidMaker, messageIdOf } from '../kernel/ids.js'
import { MailChanges, type MailChange } from './mail-changes.js'
import type { MailReach } from './reach.js'
import { checkedBody, checkedChoices, choiceAt, refuse } from './rules.js'

const refused = (r: Refusal): MailRefused => new MailRefused(r)

export const SCHEDULED = 'schedule'

export class Mailbox {
  private readonly ulids: UlidMaker
  private readonly changes: MailChanges
  readonly handoffs: Handoffs
  readonly owed: OwedReplies
  readonly reads: MailReads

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
      heirOf?: (address: string) => string | null
      assistant: () => string | null
    },
  ) {
    this.ulids = opts.ids ?? new UlidMaker()
    this.changes = new MailChanges((fn) => records.transaction(fn))
    this.handoffs = new Handoffs({
      records, reach, now: () => this.now(), run: (fn) => this.run(fn), centralu: (to, n) => this.centralu(to, n), changed: (m, to) => this.changed(m, to), across: (a) => this.across(a),
    })
    this.reads = new MailReads({ records, reach, now: () => this.now(), assistant: opts.assistant })
    this.owed = new OwedReplies({
      records, texts: opts.texts, now: () => this.now(), run: (fn) => this.run(fn), changed: (m, to) => this.changed(m, to),
      item: (m, reader) => this.reads.item(m, reader), view: (reader) => this.reads.view(reader), notice: (to, body, dedupeKey) => this.notice(to, { body, facts: {}, dedupeKey }),
    })
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now()
  }

  sessionAddress(sessionId: string): string {
    return sessionAddress(this.opts.hostId, sessionId)
  }

  labelOf(address: string): string {
    return this.reach.labelOf(address)
  }

  shownId(address: string): string {
    return this.reach.shownId(address)
  }

  onChange(listener: (c: MailChange) => void): () => void {
    return this.changes.onChange(listener)
  }

  run<T>(fn: () => T): T {
    return this.changes.run(fn)
  }

  mintId(): string {
    return messageIdOf(this.opts.hostId, this.ulids.next(this.now()))
  }

  sentAcross(sender: string, input: { id: string; to: string; text: string; needsReply: boolean; replyTo?: string; subject?: string; choices?: MailChoices; choice?: number; later?: MailLater }): MailRow {
    return this.run(() => {
      const now = this.now()
      const target = input.replyTo === undefined ? undefined : this.records.messages.message(input.replyTo)
      return this.put(
        { id: input.id, sender, body: input.text, needsReply: input.needsReply, replyTo: target?.id ?? null, createdAt: now, kind: 'message', origin: 'mail', facts: { later: input.later, choice: choiceAt(target, input.choice) }, subject: input.subject ?? null, choices: input.choices ?? null },
        [this.row(input.to, { dueAt: now, deliveredAt: now })],
      )
    })
  }

  answeredAcross(sender: string, answerId: string, askId: string): Ending {
    return this.run(() => this.end(sender, this.records.messages.message(askId), answerId, this.now()))
  }

  notice(recipient: string, input: { body: string; facts: MailFacts; dedupeKey?: string; delivered?: boolean }): MailRow | undefined {
    const stored = this.run(() => this.centralu(recipient, { kind: 'notice', ...input }))
    return stored.duplicate ? undefined : stored
  }

  announce(rootId = ''): void {
    this.changes.emit({ messageId: '', rootId, recipients: [PERSON] })
  }

  sweep(): Promise<{ messages: number }> {
    return this.records.messages.sweep(this.now())
  }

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

  private centralu(recipient: string, m: { kind: MailKind; body: string; facts: MailFacts; dedupeKey?: string; replyTo?: string; delivered?: boolean }): StoredMail {
    const now = this.now()
    return this.put(
      { sender: CENTRALU, kind: m.kind, body: m.body, facts: m.facts, dedupeKey: m.dedupeKey ?? null, replyTo: m.replyTo ?? null, origin: 'centralu' },
      [this.row(recipient, { dueAt: now, ...(m.delivered ? { deliveredAt: now, readAt: now } : {}) })],
    )
  }

  private across(address: string): boolean {
    return parseAddress(address)?.kind === 'session' && ownSessionId(address, this.opts.hostId) === null
  }

  send(from: string, input: { to: string; text: string; needsReply: boolean; choices?: readonly string[]; id?: string; via?: string; origin?: typeof SCHEDULED; also?: (mailId: string) => void }): StoredMail {
    const choices = checkedChoices(input.choices)
    const text = checkedBody(input.text)
    const to = this.writable(from, input.to)
    return this.run(() => {
      const now = this.now()
      const sent = this.put(
        { ...(input.id ? { id: input.id } : {}), sender: from, kind: 'message', body: text, needsReply: input.needsReply, choices, origin: input.origin ?? (senderKind(from) === 'person' ? 'person' : senderKind(from) === 'app' ? 'app' : 'mail') },
        [this.row(to, { dueAt: now, ...(input.via ? { via: input.via } : {}) })],
      )
      input.also?.(sent.id)
      return sent
    })
  }

  replyOf(from: string, input: ReplyInput): { target: MailRow; other: string } & Said {
    const target = this.own(from, input.mailId)
    if (target.sender === CENTRALU) throw refused({ why: 'notice', mailId: target.id })
    const other = target.sender === from ? (this.records.messages.recipients(target.id)[0]?.recipient ?? null) : target.sender
    if (other === null) throw refused({ why: 'unknown_message', mailId: target.id })
    return { target, other, ...said(this.records, from, target, input) }
  }

  replyGoesTo(from: string, input: ReplyInput, other = this.replyOf(from, input).other): string {
    if (senderKind(other) !== 'app') return this.writable(from, this.heir(other))
    if (input.kind !== 'answer') throw refused({ why: 'app_takes_answers' })
    return other
  }

  reply(from: string, input: ReplyInput & { id?: string }): { message: StoredMail; answers: MailRow; to: string } & Ending {
    const r = this.replyOf(from, input)
    const to = this.replyGoesTo(from, input, r.other)
    const app = senderKind(to) === 'app'
    return this.run(() => {
      const now = this.now()
      const message = this.put(
        {
          ...(input.id ? { id: input.id } : {}),
          sender: from, kind: 'message', body: r.text, needsReply: r.wire.needsReply, replyTo: r.wire.replyTo, facts: r.facts,
          choices: r.wire.choices ?? null, origin: senderKind(from) === 'person' ? 'person' : 'mail',
        },
        [this.row(to, app ? { dueAt: now, deliveredAt: now, readAt: now } : { dueAt: now })],
      )
      return { message, answers: r.target, to, ...this.end(from, r.ends, message.id, now) }
    })
  }

  private end(answerer: string, ask: MailRow | null | undefined, answerId: string, now: number): Ending {
    if (!ask || !this.records.replies.answer(ask.id, answerer, now, answerId)) return { ended: null, withdrawn: [] }
    return { ended: ask, withdrawn: asksUnder(this.records, answerer, ask.id).filter((q) => this.withdraw(q, now).length > 0) }
  }

  private withdraw(m: MailRow, now: number): string[] {
    const open = m.needsReply ? this.records.messages.recipients(m.id).filter((r) => r.settled === null).map((r) => r.recipient) : []
    if (open.length === 0 || this.records.replies.settle(m.id, 'all', 'withdrawn', now) === 0) return []
    this.changed(m, open)
    return open
  }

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

  pending(recipient: string): (ReaderMail & { failed: boolean })[] {
    return this.records.delivery.nextFor(recipient, this.now()).map(({ row, message }) => ({ ...this.reads.item(message, recipient), failed: row.lastError !== null }))
  }

  input(recipient: string, items: readonly ReaderMail[]): { text: string; whole: string[] } {
    return { text: this.opts.texts.delivered(items, this.reads.view(recipient)), whole: items.length === 1 ? items.map((i) => i.message.id) : [] }
  }

  delivered(recipient: string, ids: readonly string[], whole: readonly string[], at: number): void {
    this.run(() => {
      this.records.delivery.markDelivered(recipient, ids, at, null)
      if (whole.length > 0) this.records.delivery.markRead(recipient, whole, at)
    })
  }

  private writable(from: string, to: string): string {
    const why = this.reach.mayWrite(from, to)
    if (why !== null) throw refused({ why: 'cannot_write', to, reason: why === 'gone' || why === 'elsewhere' || why === 'bad_address' ? why : 'not_allowed' })
    const project = this.reach.projectOf(to)
    if (project !== null && this.reach.untrusted(project)) throw refused({ why: 'untrusted', to, projectName: this.reach.projectLabel(project) })
    return to
  }

  private heir(address: string): string {
    return this.reach.gone(address) ? (this.opts.heirOf?.(address) ?? address) : address
  }

  private own(by: string, mailId: string): MailRow {
    const m = this.records.messages.message(mailId.trim())
    if (!m) throw refused({ why: 'unknown_message', mailId })
    if (m.sender !== by && !this.records.messages.recipient(m.id, by)) throw refused({ why: 'not_yours', mailId })
    return m
  }
}
