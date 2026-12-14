import { AWAITING, WATCHED, linkHoldEnds, owedRow, type MailTable } from './mail-table.js'
import { type RecipientRow, type Settled } from './mail-shapes.js'
import type { ReleaseWhy } from './mail-facts.js'

export class MailReplies {
  constructor(private readonly t: MailTable) {}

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

  answer(messageId: string, recipient: string, at: number, answerId: string): boolean {
    return (
      this.t.db
        .prepare(
          `UPDATE mail_recipients SET settled = 'answered', settled_at = @at, answer_id = @answerId, ${linkHoldEnds(`'answered'`)}
            WHERE message_id = @messageId AND recipient = @recipient
              AND ((${owedRow()}) OR settled = 'done')
              AND EXISTS (SELECT 1 FROM mail m WHERE m.id = @messageId AND ${WATCHED})`,
        )
        .run({ messageId, recipient, at, answerId }).changes > 0
    )
  }

  isAnswer(m: { id: string; replyTo: string | null }): boolean {
    return m.replyTo !== null && this.t.db.prepare(`SELECT 1 FROM mail_recipients WHERE message_id = ? AND answer_id = ? LIMIT 1`).get(m.replyTo, m.id) !== undefined
  }

  answerHeld(messageId: string, recipient: string, answerId: string): void {
    this.t.db.prepare(`UPDATE mail_recipients SET answer_id = ? WHERE message_id = ? AND recipient = ? AND settled IS NULL`).run(answerId, messageId, recipient)
  }

  answerDropped(answerId: string): number {
    return this.t.db.prepare(`UPDATE mail_recipients SET answer_id = NULL WHERE answer_id = ? AND settled IS NULL`).run(answerId).changes
  }

  watchedFrom(sender: string): RecipientRow[] {
    return this.t.rows(`m.sender = ? AND r.settled IS NULL AND ${WATCHED} ORDER BY m.created_at, m.id, r.recipient`, sender)
  }

  markReleased(messageId: string, recipient: string, at: number, why: ReleaseWhy): boolean {
    return (
      this.t.db
        .prepare(`UPDATE mail_recipients SET released_at = ?, released_why = ?, given_again_at = NULL WHERE message_id = ? AND recipient = ? AND released_at IS NULL`)
        .run(at, why, messageId, recipient).changes > 0
    )
  }

  awaitingAnswer(recipient: string): RecipientRow[] {
    return this.t.rows(`r.recipient = ? AND ${AWAITING} ORDER BY r.delivered_at, m.id`, recipient)
  }

  countReminder(messageId: string, recipient: string, at: number): void {
    this.t.db.prepare(`UPDATE mail_recipients SET reminded = reminded + 1, reminded_at = ? WHERE message_id = ? AND recipient = ?`).run(at, messageId, recipient)
  }

  remindOnceMore(messageId: string, recipient: string): void {
    this.t.db.prepare(`UPDATE mail_recipients SET reminded = 1 WHERE message_id = ? AND recipient = ?`).run(messageId, recipient)
  }

  owedBy(recipient: string): RecipientRow[] {
    return this.t.rows(`r.recipient = ? AND ${WATCHED} AND ${owedRow('r')} ORDER BY m.created_at, m.id`, recipient)
  }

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
