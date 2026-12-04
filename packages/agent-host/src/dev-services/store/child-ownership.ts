import type Database from 'better-sqlite3'

/** Which session owns the work another session gave: the start requests waiting for the person, and a handoff's move of its children */
export class ChildOwnershipRecords {
  constructor(private readonly db: Database.Database) {}

  /**
   * A handoff's move of the original session's children to the session that took over (#693, #1475), in one
   * transaction: each moved session's `asked_by_session_id` and `parent_session_id` where they name the original, and its start_agent requests still waiting for the person (`agent_start_requests`, whose
   * stored request names its caller too). A crash before the commit leaves every row on the original; after it, every
   * row on the new session, so the next host (a swap or a restart) reads one owner either way.
   * `then`: the rest of the handoff's move that is stored elsewhere (the mail, `Handoffs.handOver`), run last in the same
   * transaction, so a refusal there leaves every row of both on the original.
   */
  moveChildren(
    from: string,
    to: string,
    move: { sessions: readonly string[]; startRequests: readonly { requestId: string; request: unknown }[] },
    then?: () => void,
  ): void {
    this.db.transaction(() => {
      const owner = this.db.prepare(
        `UPDATE sessions SET
           asked_by_session_id = CASE WHEN asked_by_session_id = @from THEN @to ELSE asked_by_session_id END,
           parent_session_id = CASE WHEN parent_session_id = @from THEN @to ELSE parent_session_id END
         WHERE id = @id`,
      )
      for (const id of move.sessions) owner.run({ from, to, id })
      const start = this.db.prepare(`UPDATE agent_start_requests SET caller_session_id = ?, request = ? WHERE request_id = ? AND caller_session_id = ?`)
      for (const r of move.startRequests) start.run(to, JSON.stringify(r.request), r.requestId, from)
      then?.()
    })()
  }
}
