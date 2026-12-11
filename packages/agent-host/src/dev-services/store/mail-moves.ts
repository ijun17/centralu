import { RECIPIENT_HOLDS, ROLE_VIA, WAITING, WATCHED, idList, isReminder, likePrefix, linkHoldEnds, toRecipient, type RecipientSql, type MailTable } from './mail-table.js'
import { type HandOverScope, type RecipientRow } from './mail-shapes.js'
import { oldSettled } from './old-mail-words.js'
import type { MailReplies } from './mail-replies.js'

/** Rows that change hands: across a link (docs/plans/linked-mail.md §6), in a handoff and to the Assistant's role (§7.7) */
export class MailMoves {
  constructor(
    private readonly t: MailTable,
    private readonly replies: MailReplies,
  ) {}

  /** Whether `sender` ever sent a message to an address that starts with `prefix` (a linked machine's sessions, `session:<hub>/<machine>.`) */
  sentToward(sender: string, prefix: string): boolean {
    return (
      this.t.db
        .prepare<[string, string], { one: number }>(`SELECT 1 AS one FROM mail m JOIN mail_recipients r ON r.message_id = m.id WHERE m.sender = ? AND r.recipient LIKE ? ESCAPE '\\' LIMIT 1`)
        .get(sender, likePrefix(prefix)) !== undefined
    )
  }

  /**
   * The rows of messages that crossed a link, with each message's sender: a row whose recipient or whose message's sender is
   * on another host (`session:<other host>/…`, or this host's id with a dotted session id: a linked machine's session as a
   * hub names it). Only those still open, or settled or released since `since`: what the other side may not have heard yet
   */
  acrossRows(ownHost: string, since: number): (RecipientRow & { sender: string })[] {
    const own = `session:${ownHost}/%`
    const dotted = `session:${ownHost}/%.%`
    const foreign = (x: string) => `(${x} LIKE 'session:%' AND (${x} NOT LIKE @own OR ${x} LIKE @dotted))`
    return this.t.db
      .prepare<{ own: string; dotted: string; since: number }, RecipientSql & { sender: string }>(
        `SELECT r.*, m.sender AS sender FROM mail_recipients r JOIN mail m ON m.id = r.message_id
          WHERE (${foreign('r.recipient')} OR ${foreign('m.sender')})
            AND (r.settled IS NULL OR r.settled_at >= @since OR r.released_at >= @since)
          ORDER BY m.created_at, m.id`,
      )
      .all({ own, dotted, since })
      .map((r) => ({ ...toRecipient(r), sender: r.sender }))
  }

  /**
   * What the other side of a link knows of a row of a message that crossed, merged forward only (§6). `copy`: this host
   * sent the message and keeps a copy, and takes from the recipient's host when it was delivered and read, how it was
   * settled and with which answer, and its release, which the recipient's host already told the sender of. `recipient`:
   * the row is this host's own recipient's, and takes only a withdrawal, which is the sender's to make. Returns whether
   * anything changed
   */
  mergeAcross(
    row: { messageId: string; recipient: string; deliveredAt: number | null; readAt: number | null; settled: string | null; settledAt: number | null; answerId: string | null; releasedAt: number | null; releasedWhy: string | null },
    side: 'copy' | 'recipient',
  ): boolean {
    if (side === 'recipient') {
      if (row.settled !== 'withdrawn') return false
      return this.replies.settle(row.messageId, row.recipient, 'withdrawn', row.settledAt ?? Date.now()) > 0
    }
    // A late answer's receipt turns `done` into `answered` (docs/plans/mail-kinds.md §5 "Receipts"); anything else settled stays as it is
    const takes = `(settled IS NULL OR settled = 'done' AND @settled = 'answered')`
    const settled = `CASE WHEN ${takes} THEN COALESCE(@settled, settled) ELSE settled END`
    return (
      this.t.db
        .prepare(
          `UPDATE mail_recipients SET
             delivered_at = COALESCE(@deliveredAt, delivered_at),
             read_at = COALESCE(read_at, @readAt),
             settled = ${settled}, ${linkHoldEnds(settled)},
             settled_at = CASE WHEN ${takes} THEN @settledAt ELSE settled_at END,
             answer_id = COALESCE(answer_id, @answerId),
             released_at = COALESCE(released_at, @releasedAt),
             released_why = COALESCE(released_why, @releasedWhy),
             told_at = CASE WHEN told_at IS NULL AND @releasedAt IS NOT NULL THEN @releasedAt ELSE told_at END
           WHERE message_id = @messageId AND recipient = @recipient
             AND (delivered_at IS NOT @deliveredAt AND @deliveredAt IS NOT NULL
               OR read_at IS NULL AND @readAt IS NOT NULL
               OR settled IS NULL AND @settled IS NOT NULL
               OR settled = 'done' AND @settled = 'answered'
               OR answer_id IS NULL AND @answerId IS NOT NULL
               OR released_at IS NULL AND @releasedAt IS NOT NULL)`,
        )
        // A peer of an earlier build tells its own words: stored as this build's (`old-mail-words.ts`)
        .run({ ...row, settled: row.settled === null ? null : (oldSettled(row.settled) ?? row.settled) }).changes > 0
    )
  }

  /**
   * A handoff: `from`'s rows that are watched and not settled, or not read (settled or not),
   * go to `to`, in `scope`. A row not read is delivered
   * afresh, with the holds about `from`'s delivery let go. Its reminders were `from`'s: their count and clock start again at `to` (docs/plans/mailbox.md §10.11). When `to` already has a row for the message, or sent it, `to`'s
   * side stays as it is: `from`'s row is deleted, or (for `to`'s own message) left. `only`: of those, these messages alone. Returns the ids of the messages moved
   */
  moveRows(from: string, to: string, scope: HandOverScope, only?: readonly string[]): string[] {
    return this.t.transaction(() => {
      const ids = this.movable(from, to, scope).filter((id) => !only || only.includes(id))
      this.t.db
        .prepare(
          `UPDATE OR IGNORE mail_recipients SET recipient = @to, turn_seq = NULL, reminded = 0, reminded_at = NULL,
             delivered_at = CASE WHEN read_at IS NULL THEN NULL ELSE delivered_at END,
             attempt_at = CASE WHEN read_at IS NULL THEN NULL ELSE attempt_at END,
             attempts = CASE WHEN read_at IS NULL THEN 0 ELSE attempts END,
             last_error = CASE WHEN read_at IS NULL THEN NULL ELSE last_error END, given_again_at = NULL,
             held = CASE WHEN read_at IS NULL AND held IN ${RECIPIENT_HOLDS} THEN NULL ELSE held END
           WHERE recipient = @from AND message_id IN (SELECT value FROM json_each(@ids))`,
        )
        .run({ from, to, ids: idList(ids) })
      this.t.dropRecipients(ids, from)
      for (const id of ids) this.carryRelease(id, from, to)
      return ids
    })
  }

  /**
   * The ids of the messages a handoff would move, in the order sent: what `moveRows` moves, read only (the archive's preview, §7.7). Not Centralu's
   * reminders to `from`: they name how long `from` left the messages, and the heir's own come on its own clock
   */
  movable(from: string, to: string, scope: HandOverScope): string[] {
    const inScope =
      scope === 'all'
        ? '1'
        : `(m.sender IN (SELECT value FROM json_each(@senders)) OR (json_valid(m.facts) AND json_extract(m.facts, '$.about.session') IN (SELECT value FROM json_each(@senders))))`
    return this.t.db
      .prepare<{ from: string; to: string; senders: string }, { id: string }>(
        `SELECT r.message_id AS id FROM mail_recipients r JOIN mail m ON m.id = r.message_id
          WHERE r.recipient = @from AND ((r.settled IS NULL AND ${WATCHED}) OR r.read_at IS NULL) AND m.sender <> @to AND ${inScope} AND NOT ${isReminder('m')}
          ORDER BY m.created_at, m.id`,
      )
      .all({ from, to, senders: idList(scope === 'all' ? [] : scope.senders) })
      .map((r) => r.id)
  }

  /**
   * The Assistant's role is `to`'s (§7.7): rows sent to the role (`isRoleVia`) and held by any other session (trashed, deleted, or
   * replaced), watched and not settled or not delivered, go to `to` and are delivered afresh, read or not, their reminders counted again. A row `to` already has stays. Returns the
   * message ids moved
   */
  moveRole(to: string): string[] {
    return this.t.transaction(() => {
      const rows = this.t.rows(
        `r.recipient <> ? AND r.via = '${ROLE_VIA}' AND ((r.settled IS NULL AND ${WATCHED}) OR (r.delivered_at IS NULL AND ${WAITING}))
          ORDER BY m.created_at, m.id`,
        to,
      )
      const move = this.t.db.prepare(
        `UPDATE OR IGNORE mail_recipients SET recipient = ?, delivered_at = NULL, read_at = NULL, attempt_at = NULL, turn_seq = NULL, attempts = 0, last_error = NULL, given_again_at = NULL, reminded = 0, reminded_at = NULL,
           held = CASE WHEN held IN ${RECIPIENT_HOLDS} THEN NULL ELSE held END
         WHERE message_id = ? AND recipient = ?`,
      )
      for (const r of rows) {
        move.run(to, r.messageId, r.recipient)
        this.t.dropRecipients([r.messageId], r.recipient)
        this.carryRelease(r.messageId, r.recipient, to)
      }
      return rows.map((r) => r.messageId)
    })
  }

  /**
   * A row moved from `from` to `to` keeps an older build's person's release (`facts.releasedTo`, §6.3): released is never held again, whoever
   * holds the row now
   */
  private carryRelease(messageId: string, from: string, to: string): void {
    this.t.db
      .prepare(
        `UPDATE mail SET facts = json_set(facts, '$.releasedTo', (SELECT json_group_array(CASE WHEN value = @from THEN @to ELSE value END) FROM json_each(mail.facts, '$.releasedTo')))
          WHERE id = @messageId AND json_valid(facts) AND json_type(facts, '$.releasedTo') = 'array'
            AND EXISTS (SELECT 1 FROM json_each(mail.facts, '$.releasedTo') WHERE value = @from)`,
      )
      .run({ messageId, from, to })
  }
}
