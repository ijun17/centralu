import { AWAITING, WATCHED, linkHoldEnds, type MailTable } from './mail-table.js'
import { type RecipientRow, type Settled } from './mail-shapes.js'
import type { ReleaseWhy } from './mail-facts.js'

/** The replies rows wait for: settling, a held answer, a release, and the reminder's cover (§10.3) */
export class MailReplies {
  constructor(private readonly t: MailTable) {}

  /**
   * Settles watched rows not settled yet: one recipient's, or every row of the message with `'all'` (no address). A row held for its link is
   * held no more (`linkHoldEnds`). Returns how many
   */
  settle(messageId: string, recipient: string, how: Settled, at: number, answerId?: string): number {
    return this.t.db
      .prepare(
        `UPDATE mail_recipients SET settled = @how, settled_at = @at, answer_id = COALESCE(@answerId, answer_id), ${linkHoldEnds('@how')}
          WHERE message_id = @messageId AND (@recipient = 'all' OR recipient = @recipient)
            AND settled IS NULL
            AND EXISTS (SELECT 1 FROM mail m WHERE m.id = @messageId AND ${WATCHED})`,
      )
      .run({ messageId, recipient, how, at, answerId: answerId ?? null }).changes
  }

  /**
   * `recipient`'s answer ends its row of ask `messageId` (docs/plans/mail-kinds.md §2.2 rule 1): an owed row, or one marked `done`, since a
   * late answer is still the answer. Returns whether it ended it
   */
  answer(messageId: string, recipient: string, at: number, answerId: string): boolean {
    return (
      this.t.db
        .prepare(
          `UPDATE mail_recipients SET settled = 'answered', settled_at = @at, answer_id = @answerId, ${linkHoldEnds(`'answered'`)}
            WHERE message_id = @messageId AND recipient = @recipient
              AND ((settled IS NULL AND answer_id IS NULL) OR settled = 'done')
              AND EXISTS (SELECT 1 FROM mail m WHERE m.id = @messageId AND ${WATCHED})`,
        )
        .run({ messageId, recipient, at, answerId }).changes > 0
    )
  }

  /**
   * Whether a row of the mail `m` replies to names `m` as the answer that ended it: what makes a mail an answer (§1.5). An answer's `reply_to` is
   * the ask it ended, so the read is by that ask's key, never a scan of `answer_id`
   */
  isAnswer(m: { id: string; replyTo: string | null }): boolean {
    return m.replyTo !== null && this.t.db.prepare(`SELECT 1 FROM mail_recipients WHERE message_id = ? AND answer_id = ? LIMIT 1`).get(m.replyTo, m.id) !== undefined
  }

  /** The recipient's answer is held for the person: the row keeps it and stays open (D8) */
  answerHeld(messageId: string, recipient: string, answerId: string): void {
    this.t.db.prepare(`UPDATE mail_recipients SET answer_id = ? WHERE message_id = ? AND recipient = ? AND settled IS NULL`).run(answerId, messageId, recipient)
  }

  /** A held answer was dismissed: the rows it was to settle are open again. Returns how many */
  answerDropped(answerId: string): number {
    return this.t.db.prepare(`UPDATE mail_recipients SET answer_id = NULL WHERE answer_id = ? AND settled IS NULL`).run(answerId).changes
  }

  /** The watched rows of `sender`'s messages not settled */
  watchedFrom(sender: string): RecipientRow[] {
    return this.t.rows(`m.sender = ? AND r.settled IS NULL AND ${WATCHED} ORDER BY m.created_at, m.id, r.recipient`, sender)
  }

  /** Centralu stops watching a row for its recipient, once: a row already released is left alone. Returns whether it was released now */
  markReleased(messageId: string, recipient: string, at: number, why: ReleaseWhy): boolean {
    return (
      this.t.db
        .prepare(`UPDATE mail_recipients SET released_at = ?, released_why = ?, given_again_at = NULL WHERE message_id = ? AND recipient = ? AND released_at IS NULL`)
        .run(at, why, messageId, recipient).changes > 0
    )
  }

  /**
   * The rows to `recipient` the unanswered reminder watches (docs/plans/mailbox.md §10.2): of a message that needs a reply, delivered, and neither
   * settled, released, answered by a held answer nor held. Oldest first
   */
  awaitingAnswer(recipient: string): RecipientRow[] {
    return this.t.rows(`r.recipient = ? AND ${AWAITING} ORDER BY r.delivered_at, m.id`, recipient)
  }

  /** One more reminder of a row (#2633: at most two, then it is handled for its reader): counted, and when */
  countReminder(messageId: string, recipient: string, at: number): void {
    this.t.db.prepare(`UPDATE mail_recipients SET reminded = reminded + 1, reminded_at = ? WHERE message_id = ? AND recipient = ?`).run(at, messageId, recipient)
  }

  /** The rows to `recipient` that still wait for its reply, delivered or not: what a stop or an archive of it ends */
  owedBy(recipient: string): RecipientRow[] {
    return this.t.rows(`r.recipient = ? AND m.needs_reply = 1 AND r.settled IS NULL AND r.answer_id IS NULL ORDER BY m.created_at, m.id`, recipient)
  }

  /** The sessions with a row the unanswered reminder watches (`awaitingAnswer`), as addresses */
  awaitingRecipients(): string[] {
    return this.t.db
      .prepare<[], { recipient: string }>(
        `SELECT DISTINCT r.recipient FROM mail_recipients r JOIN mail m ON m.id = r.message_id
          WHERE r.recipient LIKE 'session:%' AND ${AWAITING}`,
      )
      .all()
      .map((r) => r.recipient)
  }
}
