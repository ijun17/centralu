import type { MailTable, PendingRow } from './mail-table.js'

/** The turns mail starts (`mail_turns`, §6.1) */
export class MailTurns {
  constructor(private readonly t: MailTable) {}

  /**
   * A turn begins: its work message and the message that started it (§8.2 step 6), and `thread_id` NULL. An older build
   * serving the same store writes `thread_id` and leaves these two NULL; each reads only its own columns (§6.2)
   */
  startTurn(t: Omit<TurnRecord, 'endedAt' | 'outcome'>): void {
    this.t.db
      .prepare(`INSERT INTO mail_turns (session_id, turn_seq, thread_id, message_id, starter_id, started_by, started_at) VALUES (?, ?, NULL, ?, ?, ?, ?)`)
      .run(t.sessionId, t.turnSeq, t.messageId, t.starterId, t.startedBy, t.startedAt)
  }

  /** The session's turn `turnSeq`, ended or not, or null */
  turn(sessionId: string, turnSeq: number): TurnRecord | null {
    const row = this.t.db.prepare<[string, number], TurnSql>(`SELECT * FROM mail_turns WHERE session_id = ? AND turn_seq = ?`).get(sessionId, turnSeq)
    return row ? toTurnRecord(row) : null
  }

  /**
   * Centralu's notices that no delivery has begun to give whose fact `fact` is `value` (any value when null): a card's in a session (`$.card.session`,
   * mailbox.md §10.6.4) or the folder move's (`$.folderMove`), taken back once the card or the wait no longer stands
   */
  undeliveredNotices(fact: '$.card.session' | '$.folderMove', value: string | null): PendingRow[] {
    const of = `json_extract(m.facts, '${fact}')`
    return this.t.withMessages(this.t.rows(`m.sender = 'centralu' AND m.kind = 'notice' AND r.delivered_at IS NULL AND r.attempt_at IS NULL AND json_valid(m.facts) AND ${of} = COALESCE(?, ${of}) ORDER BY m.created_at, m.id`, value))
  }

  endTurn(sessionId: string, turnSeq: number, at: number, outcome: string): void {
    this.t.db.prepare(`UPDATE mail_turns SET ended_at = ?, outcome = ? WHERE session_id = ? AND turn_seq = ? AND ended_at IS NULL`).run(at, outcome, sessionId, turnSeq)
  }
}

/** A turn as this build records it (§6.1): its work message and its starter; `thread_id` is the older build's */
export type TurnRecord = { sessionId: string; turnSeq: number; messageId: string | null; starterId: string | null; startedBy: string; startedAt: number; endedAt: number | null; outcome: string | null }
type TurnSql = { session_id: string; turn_seq: number; message_id: string | null; starter_id: string | null; started_by: string; started_at: number; ended_at: number | null; outcome: string | null }
function toTurnRecord(r: TurnSql): TurnRecord {
  return { sessionId: r.session_id, turnSeq: r.turn_seq, messageId: r.message_id, starterId: r.starter_id, startedBy: r.started_by, startedAt: r.started_at, endedAt: r.ended_at, outcome: r.outcome }
}
