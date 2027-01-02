import type { MailRow, MailStore, RecipientRow } from '../dev-services/store/mailbox.js'
import type { HandledWhy, ReleaseWhy } from '../dev-services/store/mail-facts.js'
import { isPerson, parseAddress, senderKind } from '../kernel/address.js'
import type { MailTexts, StopReason } from './mail-texts.js'
import type { ReaderMail, MailView } from './port.js'
import { isUnder } from './answers.js'

type OwedDeps = {
  records: MailStore
  texts: MailTexts
  now: () => number
  run: <T>(fn: () => T) => T
  changed: (m: Pick<MailRow, 'id' | 'rootId'>, recipients: readonly string[]) => void
  item: (m: MailRow, reader: string) => ReaderMail
  view: (reader: string) => MailView
  notice: (to: string, body: string, dedupeKey?: string) => unknown
}

const STOP_RELEASES: Partial<Record<StopReason['why'], ReleaseWhy>> = { error: 'error', limit: 'limit' }

export class OwedReplies {
  constructor(private readonly d: OwedDeps) {}

  unanswered(recipient: string, personWroteSince: (since: number) => boolean): { row: RecipientRow; item: ReaderMail }[] {
    const { messages } = this.d.records
    return this.d.records.replies.awaitingAnswer(recipient).flatMap((row) => {
      const m = messages.message(row.messageId)
      if (!m) return []
      const paused = messages.search({ unansweredFrom: recipient, since: row.deliveredAt ?? m.createdAt }).some((q) => {
        if (isUnder(this.d.records, q, m.id)) return true
        const to = messages.recipients(q.id)[0]?.recipient
        if (to !== undefined && isPerson(to)) return !personWroteSince(q.createdAt)
        return m.replyTo === null && q.replyTo === null && to !== undefined && senderKind(to) === 'session'
      })
      return paused ? [] : [{ row, item: this.d.item(m, recipient) }]
    })
  }

  reminderText(recipient: string, rows: readonly { item: ReaderMail }[]): string {
    const { messages } = this.d.records
    const toPerson = messages
      .search({ unansweredFrom: recipient })
      .filter((q) => messages.recipients(q.id).some((r) => isPerson(r.recipient)))
      .reverse()
    return this.d.texts.reminder(rows.map((r) => r.item), this.d.view(recipient), toPerson)
  }

  reminded(recipient: string, rows: readonly { row: RecipientRow }[]): void {
    const now = this.d.now()
    this.d.run(() => {
      for (const { row } of rows) this.d.records.replies.countReminder(row.messageId, recipient, now)
    })
  }

  handledAfterReminders(recipient: string, row: RecipientRow): void {
    const m = this.d.records.messages.message(row.messageId)
    if (!m) return
    this.d.run(() => {
      if (this.d.records.replies.settle(m.id, recipient, 'done', this.d.now()) === 0) return
      this.d.changed(m, [recipient])
      this.toldSender(m, { why: 'reminders' }, (by) => this.d.texts.unansweredAfterReminders(m, by), recipient)
    })
  }

  stopped(session: string, reason: StopReason, at = this.d.now()): void {
    const owed = reason.why === 'person' || reason.why === 'stoppedBy'
    const release = STOP_RELEASES[reason.why]
    this.d.run(() => {
      for (const row of this.d.records.replies.owedBy(session)) {
        const m = this.d.records.messages.message(row.messageId)
        if (!m) continue
        if (owed && (senderKind(m.sender) === 'app' || m.createdAt > at)) continue
        if (owed && !this.d.records.delivery.markStopTold(m.id, session, this.d.now())) continue
        if (!owed) {
          if (this.d.records.replies.settle(m.id, session, 'done', this.d.now()) === 0) continue
          if (release && row.deliveredAt === null) this.d.records.replies.markReleased(m.id, session, this.d.now(), release)
          this.d.changed(m, [session])
        }
        const told = reason.why === 'stoppedBy' ? { ...reason, you: m.sender === reason.by } : reason
        this.toldSender(m, reason, (by) => this.d.texts.stoppedWithout(m, by, told), session)
      }
    })
  }

  cannotStart(session: string, error: string): void {
    this.d.run(() => {
      for (const row of this.d.records.replies.owedBy(session)) {
        const m = this.d.records.messages.message(row.messageId)
        if (!m || (row.deliveredAt === null && row.lastError === null)) continue
        this.noticeAbout(m.sender, (by) => this.d.texts.cannotStart(m, by, error), session, `cannotStart:${m.id}:${session}`)
      }
    })
  }

  senderArchived(session: string): void {
    this.d.run(() => {
      for (const m of this.d.records.messages.search({ unansweredFrom: session })) {
        for (const row of this.d.records.messages.recipients(m.id)) {
          if (row.settled !== null || this.d.records.replies.settle(m.id, row.recipient, 'withdrawn', this.d.now()) === 0) continue
          this.d.changed(m, [row.recipient])
          this.noticeAbout(row.recipient, (by) => this.d.texts.senderArchived(m, by), session)
        }
      }
    })
  }

  toldSender(m: MailRow, why: HandledWhy, body: (about: { name: string; id: string }) => string, about: string): void {
    if (senderKind(m.sender) === 'app') this.d.records.messages.handledWhy(m.id, why)
    else this.noticeAbout(m.sender, body, about)
  }

  noticeAbout(to: string, body: (about: { name: string; id: string }) => string, about: string, dedupeKey?: string): void {
    if (parseAddress(to)?.kind !== 'session' || isPerson(to)) return
    const by = this.d.view(to).party(about) ?? { name: 'the person', id: 'person' }
    this.d.notice(to, body(by), dedupeKey)
  }
}
