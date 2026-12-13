import type Database from 'better-sqlite3'

export class ChildOwnershipRecords {
  constructor(private readonly db: Database.Database) {}

  moveChildren(
    from: string,
    to: string,
    move: { sessions: readonly string[] },
    then?: () => void,
  ): void {
    const repoint = `UPDATE sessions SET
           asked_by_session_id = CASE WHEN asked_by_session_id = @from THEN @to ELSE asked_by_session_id END,
           parent_session_id = CASE WHEN parent_session_id = @from THEN @to ELSE parent_session_id END`
    this.db.transaction(() => {
      const owner = this.db.prepare(`${repoint} WHERE id = @id`)
      for (const id of move.sessions) owner.run({ from, to, id })
      this.db.prepare(`${repoint} WHERE deleted_at IS NOT NULL AND (asked_by_session_id = @from OR parent_session_id = @from)`).run({ from, to })
      then?.()
    })()
  }
}
