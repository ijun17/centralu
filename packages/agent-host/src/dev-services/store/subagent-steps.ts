import { oneRow } from './rows.js'
import type Database from 'better-sqlite3'
import { stampAfter } from './archive-stamp.js'

export type SubagentStepsRow = {
  sessionId: string
  name: string
  tool: string
  projectId: string | null
  projectName: string | null
  runs: number
  steps: number
  bytes: number
}

export type TrashedSubagentStepsRow = SubagentStepsRow & { deletedAt: number }

const CHUNK = 250

const STEP_BYTES = `COALESCE(SUM(LENGTH(CAST(sm.payload AS BLOB))), 0)`

export class SubagentStepRecords {
  private lastMovedAt = 0

  constructor(private readonly db: Database.Database) {}

  listHeld(): SubagentStepsRow[] {
    return this.list<SubagentStepsRow>(`sm.trashed_at IS NULL`, '')
  }

  listTrashed(): TrashedSubagentStepsRow[] {
    return this.list<TrashedSubagentStepsRow>(`sm.trashed_at IS NOT NULL`, ', MAX(sm.trashed_at) as deletedAt')
  }

  private list<Row extends SubagentStepsRow>(which: string, more: string): Row[] {
    return this.db
      .prepare<unknown[], Row>(
        `SELECT s.id as sessionId, s.name, s.tool, s.project_id as projectId, p.name as projectName,
                COUNT(DISTINCT sm.parent_call_id) as runs, COUNT(*) as steps, ${STEP_BYTES} as bytes${more}
           FROM subagent_messages sm
           JOIN sessions s ON s.id = sm.session_id AND s.deleted_at IS NULL
           LEFT JOIN projects p ON p.id = s.project_id
          WHERE ${which}
          GROUP BY s.id
          ORDER BY ${more ? 'deletedAt DESC' : 'bytes DESC'}, s.rowid DESC`,
      )
      .all()
  }

  async trash(sessionId: string, now = Date.now(), chunk = CHUNK): Promise<{ steps: number; bytes: number } | null> {
    if (!this.isLive(sessionId)) return null
    const { last } = oneRow(this.db.prepare<unknown[], { last: number | null }>(`SELECT MAX(rowid) as last FROM subagent_messages WHERE session_id = ?`).get(sessionId))
    if (last === null) return { steps: 0, bytes: 0 }
    const { prev } = oneRow(
      this.db
        .prepare<unknown[], { prev: number | null }>(`SELECT MAX(trashed_at) as prev FROM subagent_messages WHERE session_id = ? AND trashed_at IS NOT NULL`)
        .get(sessionId),
    )
    const at = Math.max(stampAfter(this.lastMovedAt, now), (prev ?? 0) + 1)
    this.lastMovedAt = at
    const pick = this.db.prepare<unknown[], { rowid: number; bytes: number }>(
      `SELECT rowid, LENGTH(CAST(payload AS BLOB)) as bytes FROM subagent_messages
        WHERE session_id = ? AND trashed_at IS NULL AND rowid <= ? LIMIT ?`,
    )
    const mark = this.db.prepare(`UPDATE subagent_messages SET trashed_at = ? WHERE rowid = ?`)
    const moved = { steps: 0, bytes: 0 }
    await this.inChunks(() => {
      const rows = pick.all(sessionId, last, chunk)
      for (const r of rows) {
        mark.run(at, r.rowid)
        moved.steps++
        moved.bytes += r.bytes
      }
      return rows.length < chunk
    })
    return moved
  }

  async restore(sessionId: string, chunk = CHUNK): Promise<boolean> {
    if (!this.hasTrashed(sessionId)) return false
    const pick = this.db.prepare<unknown[], { rowid: number }>(`SELECT rowid FROM subagent_messages WHERE session_id = ? AND trashed_at IS NOT NULL LIMIT ?`)
    const unmark = this.db.prepare(`UPDATE subagent_messages SET trashed_at = NULL WHERE rowid = ?`)
    await this.inChunks(() => {
      const rows = pick.all(sessionId, chunk)
      for (const r of rows) unmark.run(r.rowid)
      return rows.length < chunk
    })
    return true
  }

  async purge(sessionId: string, upTo: number, chunk = CHUNK): Promise<boolean> {
    if (!this.hasTrashed(sessionId, upTo)) return false
    const pick = this.db.prepare<unknown[], { rowid: number }>(
      `SELECT rowid FROM subagent_messages WHERE session_id = ? AND trashed_at IS NOT NULL AND trashed_at <= ? LIMIT ?`,
    )
    const drop = this.db.prepare(`DELETE FROM subagent_messages WHERE rowid = ?`)
    await this.inChunks(() => {
      const rows = pick.all(sessionId, upTo, chunk)
      for (const r of rows) drop.run(r.rowid)
      return rows.length < chunk
    })
    return true
  }

  trashedOf(sessionId: string, parentCallId: string): number {
    const row = oneRow(
      this.db
        .prepare<unknown[], { n: number }>(`SELECT COUNT(*) as n FROM subagent_messages WHERE session_id = ? AND parent_call_id = ? AND trashed_at IS NOT NULL`)
        .get(sessionId, parentCallId),
    )
    return row.n
  }

  hasTrashed(sessionId: string, upTo = Number.MAX_SAFE_INTEGER): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM subagent_messages sm JOIN sessions s ON s.id = sm.session_id AND s.deleted_at IS NULL
          WHERE sm.session_id = ? AND sm.trashed_at IS NOT NULL AND sm.trashed_at <= ? LIMIT 1`,
      )
      .get(sessionId, upTo)
  }

  private isLive(sessionId: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM sessions WHERE id = ? AND deleted_at IS NULL`).get(sessionId)
  }

  private async inChunks(step: () => boolean): Promise<void> {
    const once = this.db.transaction(step)
    while (!once()) await new Promise<void>((resolve) => setImmediate(resolve))
  }
}
