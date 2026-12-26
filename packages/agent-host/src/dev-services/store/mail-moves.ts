import { RECIPIENT_HOLDS, ROLE_VIA, WAITING, WATCHED, idList, isReminder, likePrefix, linkHoldEnds, pastPrefix, toRecipient, type RecipientSql, type MailTable } from './mail-table.js'
import { type HandOverScope, type RecipientRow } from './mail-shapes.js'
import { oldSettled } from './old-mail-words.js'
import type { MailReplies } from './mail-replies.js'

export class MailMoves {
  constructor(
    private readonly t: MailTable,
    private readonly replies: MailReplies,
  ) {}

  sentToward(sender: string, prefix: string): boolean {
    return (
      this.t.db
        .prepare<[string, string], { one: number }>(`SELECT 1 AS one FROM mail m JOIN mail_recipients r ON r.message_id = m.id WHERE m.sender = ? AND r.recipient LIKE ? ESCAPE '\\' LIMIT 1`)
        .get(sender, likePrefix(prefix)) !== undefined
    )
  }

  acrossRows(ownHost: string, machineIds: readonly string[], since: number): (RecipientRow & { sender: string })[] {
    const own = `session:${ownHost}/`
    const ranges = [['session:', own], [pastPrefix(own), pastPrefix('session:')], ...machineIds.map((id) => [`${own}${id}.`, pastPrefix(`${own}${id}.`)])]
    const within = (address: string) => `${address} >= x.value->>0 AND ${address} < x.value->>1`
    return this.t.db
      .prepare<{ ranges: string; since: number }, RecipientSql & { sender: string }>(
        `SELECT r.*, m.sender AS sender FROM mail_recipients r CROSS JOIN mail m ON m.id = r.message_id
          WHERE r.rowid IN (
              SELECT r.rowid FROM json_each(@ranges) x CROSS JOIN mail_recipients r ON ${within('r.recipient')}
              UNION SELECT r.rowid FROM json_each(@ranges) x CROSS JOIN mail m ON ${within('m.sender')} CROSS JOIN mail_recipients r ON r.message_id = m.id)
            AND (r.settled IS NULL OR r.settled_at >= @since OR r.released_at >= @since)
          ORDER BY m.created_at, m.id, r.recipient`,
      )
      .all({ ranges: JSON.stringify(ranges), since })
      .map((r) => ({ ...toRecipient(r), sender: r.sender }))
  }

  mergeAcross(
    row: { messageId: string; recipient: string; deliveredAt: number | null; readAt: number | null; settled: string | null; settledAt: number | null; answerId: string | null; releasedAt: number | null; releasedWhy: string | null },
    side: 'copy' | 'recipient',
  ): boolean {
    if (side === 'recipient') {
      if (row.settled !== 'withdrawn') return false
      return this.replies.settle(row.messageId, row.recipient, 'withdrawn', row.settledAt ?? Date.now()) > 0
    }
    return (
      this.t.db
        .prepare(
          `UPDATE mail_recipients SET
             delivered_at = COALESCE(@deliveredAt, delivered_at),
             read_at = COALESCE(read_at, @readAt),
             settled = COALESCE(settled, @settled), ${linkHoldEnds('COALESCE(settled, @settled)')},
             settled_at = CASE WHEN settled IS NULL THEN @settledAt ELSE settled_at END,
             answer_id = COALESCE(answer_id, @answerId),
             released_at = COALESCE(released_at, @releasedAt),
             released_why = COALESCE(released_why, @releasedWhy),
             told_at = CASE WHEN told_at IS NULL AND @releasedAt IS NOT NULL THEN @releasedAt ELSE told_at END
           WHERE message_id = @messageId AND recipient = @recipient
             AND (delivered_at IS NOT @deliveredAt AND @deliveredAt IS NOT NULL
               OR read_at IS NULL AND @readAt IS NOT NULL
               OR settled IS NULL AND @settled IS NOT NULL
               OR answer_id IS NULL AND @answerId IS NOT NULL
               OR released_at IS NULL AND @releasedAt IS NOT NULL)`,
        )
        .run({ ...row, settled: row.settled === null ? null : (oldSettled(row.settled) ?? row.settled) }).changes > 0
    )
  }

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

  renameRow(messageId: string, from: string, to: string): void {
    this.t.transaction(() => {
      this.t.db.prepare(`UPDATE mail_recipients SET recipient = ? WHERE message_id = ? AND recipient = ?`).run(to, messageId, from)
      this.carryRelease(messageId, from, to)
    })
  }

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
