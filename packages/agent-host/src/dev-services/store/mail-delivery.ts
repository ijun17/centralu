import { HIDDEN_SQL, LINK_HOLD, ROLE_VIA, WAITING, idList, isReminder, type MailTable } from './mail-table.js'
import { type PendingRow, type RecipientRow } from './mail-shapes.js'

export class MailDeliveryRows {
  constructor(private readonly t: MailTable) {}

  pendingFor(recipient: string, now: number, again = false): PendingRow[] {
    return this.t.withMessages(
      this.t.rows(`r.recipient = ? AND ${WAITING} AND r.due_at <= ? AND (r.delivered_at IS NULL OR ? = 1) ORDER BY m.created_at, m.id`, recipient, now, again ? 1 : 0),
    )
  }

  nextFor(recipient: string, now: number): PendingRow[] {
    const rows = this.pendingFor(recipient, now)
    const opening = rows.find(({ message }) => message.facts.opening)
    return opening ? [opening] : rows
  }

  hasMessageAfter(recipient: string, now: number, since: number): boolean {
    return this.pendingFor(recipient, now).some(({ message }) => message.kind === 'message' && message.createdAt > since)
  }

  unreadFor(recipient: string): PendingRow[] {
    return this.t.withMessages(
      this.t.rows(
        `r.recipient = ? AND r.read_at IS NULL AND COALESCE(r.held, '') NOT IN (${HIDDEN_SQL}, 'dismissed') ORDER BY m.created_at, m.id`,
        recipient,
      ),
    )
  }

  dueRecipients(): string[] {
    return this.t.db
      .prepare<[], { recipient: string }>(`SELECT DISTINCT r.recipient FROM mail_recipients r WHERE r.delivered_at IS NULL AND ${WAITING}`)
      .all()
      .map((r) => r.recipient)
  }

  markAttempt(recipient: string, ids: readonly string[], at: number): void {
    this.t.update('attempt_at = ?, attempts = attempts + 1', [at], recipient, ids)
  }

  markDelivered(recipient: string, ids: readonly string[], at: number, turnSeq: number | null): void {
    this.t.transaction(() => {
      this.t.update('delivered_at = ?, last_error = NULL, given_again_at = NULL, turn_seq = ?', [at, turnSeq], recipient, ids)
      this.t.db
        .prepare(
          `UPDATE mail_recipients SET reminded = reminded + 1, reminded_at = @at
            WHERE recipient = @recipient AND message_id IN (
              SELECT o.value FROM mail n, json_each(n.facts, '$.of') o
               WHERE n.id IN (SELECT value FROM json_each(@ids)) AND ${isReminder('n')}
                 AND (mail_recipients.reminded_at IS NULL OR mail_recipients.reminded_at < n.created_at))`,
        )
        .run({ at, recipient, ids: idList(ids) })
    })
  }

  markRead(recipient: string, ids: readonly string[], at: number): number {
    return this.t.update('read_at = COALESCE(read_at, ?)', [at], recipient, ids)
  }

  failedTry(recipient: string, ids: readonly string[], error: string, retryAt: number): void {
    this.t.update('attempt_at = NULL, last_error = ?, due_at = ?', [error, retryAt], recipient, ids)
  }

  takeBack(recipient: string, ids: readonly string[]): void {
    this.t.update('attempt_at = NULL, attempts = MAX(attempts - 1, 0)', [], recipient, ids, 'delivered_at IS NULL')
  }

  undeliver(recipient: string, ids: readonly string[], deliveredAt: number, again?: { at: number }): string[] {
    const where = `recipient = ? AND delivered_at = ? AND (held IS NULL OR held = 'released')${again ? ' AND settled IS NULL' : ''} AND message_id IN (SELECT value FROM json_each(?))`
    const args: [string, number, string] = [recipient, deliveredAt, idList(ids)]
    const set = again ? `, attempt_at = NULL, given_again_at = ?, due_at = ?` : ''
    return this.t.transaction(() => {
      const put = this.t.db.prepare<[string, number, string], { message_id: string }>(`SELECT message_id FROM mail_recipients WHERE ${where}`).all(...args).map((r) => r.message_id)
      this.t.db.prepare(`UPDATE mail_recipients SET delivered_at = NULL, read_at = NULL, turn_seq = NULL${set} WHERE ${where}`).run(...(again ? [again.at, again.at, ...args] : args))
      return put
    })
  }

  releaseGone(gone: readonly { recipient: string; sessionId: string }[], at: number): number {
    const release = this.t.db.prepare(
      `UPDATE mail_recipients AS r SET released_at = ?, released_why = 'gone'
        WHERE r.recipient = ? AND r.delivered_at IS NULL AND r.via IS NOT '${ROLE_VIA}' AND ${WAITING}
          AND NOT EXISTS (SELECT 1 FROM sessions WHERE id = ? AND deleted_at IS NULL)`,
    )
    return this.t.transaction(() => gone.reduce((n, g) => n + release.run(at, g.recipient, g.sessionId).changes, 0))
  }

  interrupted(): RecipientRow[] {
    return this.t.rows(`r.attempt_at IS NOT NULL AND r.delivered_at IS NULL AND ${WAITING}`)
  }

  linkHeldUntold(): RecipientRow[] {
    return this.t.rows(`r.held = '${LINK_HOLD}' AND r.told_at IS NULL ORDER BY m.created_at, m.id, r.recipient`)
  }

  markLinkHeldTold(rows: readonly Pick<RecipientRow, 'messageId' | 'recipient'>[], at: number): void {
    for (const r of rows) this.t.update('told_at = ?', [at], r.recipient, [r.messageId], `held = '${LINK_HOLD}'`)
  }

  markStopTold(messageId: string, recipient: string, at: number): boolean {
    return this.t.update('told_at = ?', [at], recipient, [messageId], 'told_at IS NULL') > 0
  }

  undeliveredNotices(fact: '$.card.session' | '$.folderMove', value: string | null): PendingRow[] {
    const of = `json_extract(m.facts, '${fact}')`
    return this.t.withMessages(this.t.rows(`m.sender = 'centralu' AND m.kind = 'notice' AND r.delivered_at IS NULL AND r.attempt_at IS NULL AND json_valid(m.facts) AND ${of} = COALESCE(?, ${of}) ORDER BY m.created_at, m.id`, value))
  }
}
