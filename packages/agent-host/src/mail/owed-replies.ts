import type { MailRow, MailStore, RecipientRow } from '../dev-services/store/mailbox.js'
import type { HandledWhy, ReleaseWhy } from '../dev-services/store/mail-facts.js'
import { isPerson, parseAddress, senderKind } from '../kernel/address.js'
import type { MailTexts, StopReason } from './mail-texts.js'
import type { ReaderMail, MailView } from './port.js'
import { isUnder } from './answers.js'

/** What it reads and writes with: the mailbox's records, words, clock and transaction, and how it shows a mail to a reader */
type OwedDeps = {
  records: MailStore
  texts: MailTexts
  now: () => number
  run: <T>(fn: () => T) => T
  /** A change to `m` for these recipients, told once the transaction commits */
  changed: (m: Pick<MailRow, 'id' | 'rootId'>, recipients: readonly string[]) => void
  item: (m: MailRow, reader: string) => ReaderMail
  view: (reader: string) => MailView
  /** A notice from Centralu to `to` */
  notice: (to: string, body: string) => unknown
}

/**
 * The replies a reader owes (docs/agent-host/tool-profiles.md "Mail"): what a reminder names and its words (W17), two reminders
 * unanswered (W18), the reader stopped or archived owing them (W19), and a sender archived with no one taking over (design §12).
 * Each runs in the mailbox's transaction.
 */
/** What an error or a usage limit releases the rows it settled with (`OwedReplies.stopped`); an archive or a delete releases nothing */
const STOP_RELEASES: Partial<Record<StopReason['why'], ReleaseWhy>> = { error: 'error', limit: 'limit' }

export class OwedReplies {
  constructor(private readonly d: OwedDeps) {}

  /**
   * The asks `recipient` was given and has not answered, which a reminder may name now: delivered, open, and not set aside (docs/plans/mail-kinds.md
   * §3.2). An ask M is set aside while its reader has an open ask q, sent after M reached it, that is (a) under M, a question about it; (b) to the
   * person, who has not written to the reader since q (`personWroteSince`); or (c) a new conversation to another agent while M is a task
   */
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

  /** W17's words for these rows, with the reader's open asks to the person, which they may have answered in the conversation (§1.5) */
  reminderText(recipient: string, rows: readonly { item: ReaderMail }[]): string {
    const { messages } = this.d.records
    const toPerson = messages
      .search({ unansweredFrom: recipient })
      .filter((q) => messages.recipients(q.id).some((r) => isPerson(r.recipient)))
      .reverse()
    return this.d.texts.reminder(rows.map((r) => r.item), this.d.view(recipient), toPerson)
  }

  /** The reminder naming these rows was given: each counts as reminded once more */
  reminded(recipient: string, rows: readonly { row: RecipientRow }[]): void {
    const now = this.d.now()
    this.d.run(() => {
      for (const { row } of rows) this.d.records.replies.countReminder(row.messageId, recipient, now)
    })
  }

  /** Two reminders went unanswered: the mail is marked handled for its reader, and its sender told (W18) */
  handledAfterReminders(recipient: string, row: RecipientRow): void {
    const m = this.d.records.messages.message(row.messageId)
    if (!m) return
    this.d.run(() => {
      if (this.d.records.replies.settle(m.id, recipient, 'done', this.d.now()) === 0) return
      this.d.changed(m, [recipient])
      this.toldSender(m, { why: 'reminders' }, (by) => this.d.texts.unansweredAfterReminders(m, by), recipient)
    })
  }

  /**
   * `session` stopped or was archived owing replies, and each sender is told why (W19). A stop by the person or a session leaves them owed
   * (owner 12-06): the mail stays, delivered or waiting, and reaches the session when it runs again (`MailDelivery`, `mail_stopped:`); an app
   * sender, which takes no mail, is told nothing. Otherwise each is marked handled for it; an error or a usage limit also releases what it
   * settled before it was delivered, while an archive does not
   */
  stopped(session: string, reason: StopReason): void {
    const owed = reason.why === 'person' || reason.why === 'stoppedBy'
    const release = STOP_RELEASES[reason.why]
    this.d.run(() => {
      for (const row of this.d.records.replies.owedBy(session)) {
        const m = this.d.records.messages.message(row.messageId)
        if (!m) continue
        if (owed && senderKind(m.sender) === 'app') continue
        // Left owed, its sender is told once (review L2): a session stopped again before it answers tells nobody again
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

  /** `session` was archived with no session taking over from it: the mail it sent that waits for a reply is withdrawn, and each reader told (design §12) */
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

  /**
   * The sender of `m` hears why `about` left it without a reply: a session by a notice from Centralu, an app as the mail's state, as
   * it takes no mail (design §7, §12)
   */
  toldSender(m: MailRow, why: HandledWhy, body: (about: { name: string; id: string }) => string, about: string): void {
    if (senderKind(m.sender) === 'app') this.d.records.messages.handledWhy(m.id, why)
    else this.noticeAbout(m.sender, body, about)
  }

  /** A notice from Centralu to a session `to` about `about`, named as `to` names it; none to the person, an app or another computer's party */
  noticeAbout(to: string, body: (about: { name: string; id: string }) => string, about: string): void {
    if (parseAddress(to)?.kind !== 'session' || isPerson(to)) return
    const by = this.d.view(to).party(about) ?? { name: 'the person', id: 'person' }
    this.d.notice(to, body(by))
  }
}
