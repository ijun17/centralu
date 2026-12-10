import { HIDDEN_SQL, LINK_HOLD, WAITING, idList, isReminder, type MailTable } from './mail-table.js'
import { type PendingRow, type RecipientRow } from './mail-shapes.js'

/** Delivery of each row to its recipient (§8): what is due, the tries, and what a turn took in */
export class MailDeliveryRows {
  constructor(private readonly t: MailTable) {}

  /**
   * What `recipient` may be delivered, with its message, oldest first: rows waiting and due by `now`, not delivered yet
   * (or, with `again`, delivered and still unread: a wake that points at what has not been read)
   */
  pendingFor(recipient: string, now: number, again = false): PendingRow[] {
    return this.t.withMessages(
      this.t.rows(`r.recipient = ? AND ${WAITING} AND r.due_at <= ? AND (r.delivered_at IS NULL OR ? = 1) ORDER BY m.created_at, m.id`, recipient, now, again ? 1 : 0),
    )
  }

  /** What `recipient` may read and has not, due or not and delivered or not, with its message, oldest first: not what is held out (a phantom, §5.5; `mail read` with no id, the Inbox; §8.4) */
  unreadFor(recipient: string): PendingRow[] {
    return this.t.withMessages(
      this.t.rows(
        `r.recipient = ? AND r.read_at IS NULL AND COALESCE(r.held, '') NOT IN (${HIDDEN_SQL}, 'dismissed') ORDER BY m.created_at, m.id`,
        recipient,
      ),
    )
  }

  /** The recipients with mail waiting to be delivered, due or not: whom the delivery sweep looks at */
  dueRecipients(): string[] {
    return this.t.db
      .prepare<[], { recipient: string }>(`SELECT DISTINCT r.recipient FROM mail_recipients r WHERE r.delivered_at IS NULL AND ${WAITING}`)
      .all()
      .map((r) => r.recipient)
  }

  /** Committed before a delivery is tried: a host that dies before `markDelivered` leaves a delivery that may have gone */
  markAttempt(recipient: string, ids: readonly string[], at: number): void {
    this.t.update('attempt_at = ?, attempts = attempts + 1', [at], recipient, ids)
  }

  /** The tool took them, in the turn `turnSeq` started or joined (null: delivered quietly outside a turn) */
  markDelivered(recipient: string, ids: readonly string[], at: number, turnSeq: number | null): void {
    this.t.transaction(() => {
      this.t.update('delivered_at = ?, last_error = NULL, given_again_at = NULL, turn_seq = ?', [at, turnSeq], recipient, ids)
      // A reminder counts once on each row it names, when it is delivered (docs/plans/mailbox.md §10.4): a row reminded after the reminder was written
      // was counted by that delivery already, so a reminder given again counts nothing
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

  /** Read, keeping an earlier read time */
  markRead(recipient: string, ids: readonly string[], at: number): number {
    return this.t.update('read_at = COALESCE(read_at, ?)', [at], recipient, ids)
  }

  /** The tool did not take them: due again at `retryAt` (the next sweep's), the error kept for the Inbox */
  failedTry(recipient: string, ids: readonly string[], error: string, retryAt: number): void {
    this.t.update('attempt_at = NULL, last_error = ?, due_at = ?', [error, retryAt], recipient, ids)
  }

  /** A try not made after all: the attempt is taken back and counts for nothing */
  takeBack(recipient: string, ids: readonly string[]): void {
    this.t.update('attempt_at = NULL, attempts = MAX(attempts - 1, 0)', [], recipient, ids, 'delivered_at IS NULL')
  }

  /**
   * A delivery the tool failed late: the rows that delivery marked delivered at `deliveredAt` are unread and undelivered again, unless held since.
   * `again`: a task a turn took in while it ran, given again at rest (#2369): due at `at`, marked `given_again_at` (`RecipientRow.givenAgainAt`),
   * unless settled since. Returns the ids put back
   */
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

  /** Deliveries tried and not known to have gone: what a host that starts finds a previous one left */
  interrupted(): RecipientRow[] {
    return this.t.rows(`r.attempt_at IS NOT NULL AND r.delivered_at IS NULL AND ${WAITING}`)
  }

  /** The rows an earlier build held for their link (`LINK_HOLD`) whose sender was not told they never go (`MailAcross.tellUnsent`) */
  linkHeldUntold(): RecipientRow[] {
    return this.t.rows(`r.held = '${LINK_HOLD}' AND r.told_at IS NULL ORDER BY m.created_at, m.id, r.recipient`)
  }

  /** Those rows' senders were told at `at`, so they are told no more */
  markLinkHeldTold(rows: readonly Pick<RecipientRow, 'messageId' | 'recipient'>[], at: number): void {
    for (const r of rows) this.t.update('told_at = ?', [at], r.recipient, [r.messageId], `held = '${LINK_HOLD}'`)
  }

  /** The sender of `messageId` was told at `at` that `recipient` stopped owing it a reply (W19): told once, whatever stops come after. False when it was already */
  markStopTold(messageId: string, recipient: string, at: number): boolean {
    return this.t.update('told_at = ?', [at], recipient, [messageId], 'told_at IS NULL') > 0
  }

  /**
   * Centralu's notices that no delivery has begun to give whose fact `fact` is `value` (any value when null): a card's in a session (`$.card.session`,
   * mailbox.md §10.6.4) or the folder move's (`$.folderMove`), taken back once the card or the wait no longer stands
   */
  undeliveredNotices(fact: '$.card.session' | '$.folderMove', value: string | null): PendingRow[] {
    const of = `json_extract(m.facts, '${fact}')`
    return this.t.withMessages(this.t.rows(`m.sender = 'centralu' AND m.kind = 'notice' AND r.delivered_at IS NULL AND r.attempt_at IS NULL AND json_valid(m.facts) AND ${of} = COALESCE(?, ${of}) ORDER BY m.created_at, m.id`, value))
  }
}
