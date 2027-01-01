import { oneRow } from './rows.js'
import type Database from 'better-sqlite3'
import { stampAfter } from './archive-stamp.js'
import { inSlices, sizeInSlices, SLICE, turnForOthers } from './in-slices.js'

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

const LIVE_STEPS = { state: 'trashed_at IS NULL', table: 'subagent_messages', where: 'session_id = ? AND trashed_at IS NULL', order: ['parent_call_id', 'rowid'] } as const
const TRASHED_STEPS = { state: 'trashed_at IS NOT NULL', table: 'subagent_messages', where: 'session_id = ? AND trashed_at IS NOT NULL', order: ['trashed_at', 'parent_call_id', 'rowid'] } as const

export class SubagentStepRecords {
  private lastMovedAt = 0

  private slicesMoved = 0

  constructor(private readonly db: Database.Database) {}

  async listHeld(slice = SLICE): Promise<SubagentStepsRow[]> {
    const held = await this.list(LIVE_STEPS, slice)
    return held.map(({ deletedAt: _, ...row }) => row).sort((a, b) => b.bytes - a.bytes)
  }

  async listTrashed(slice = SLICE): Promise<TrashedSubagentStepsRow[]> {
    const trashed = await this.list(TRASHED_STEPS, slice)
    return trashed.sort((a, b) => b.deletedAt - a.deletedAt)
  }

  private async list(which: typeof LIVE_STEPS | typeof TRASHED_STEPS, slice: number): Promise<TrashedSubagentStepsRow[]> {
    const holders = this.db
      .prepare<unknown[], { id: string }>(
        `SELECT s.id FROM sessions s WHERE s.deleted_at IS NULL
            AND EXISTS (SELECT 1 FROM subagent_messages WHERE session_id = s.id AND ${which.state}) ORDER BY s.rowid DESC`,
      )
      .all()
    const about = this.db.prepare<unknown[], Pick<SubagentStepsRow, 'sessionId' | 'name' | 'tool' | 'projectId' | 'projectName'>>(
      `SELECT s.id as sessionId, s.name, s.tool, s.project_id as projectId, p.name as projectName
         FROM sessions s LEFT JOIN projects p ON p.id = s.project_id WHERE s.id = ? AND s.deleted_at IS NULL`,
    )
    const listed: TrashedSubagentStepsRow[] = []
    for (const { id } of holders) {
      const { calls, deletedAt, size } = await this.unmoved(async () => {
        const calls = new Set<string>()
        let deletedAt = 0
        const size = await sizeInSlices(this.db, which, id, slice, (rows) => {
          for (const row of rows) {
            calls.add(row.parent_call_id)
            deletedAt = row.trashed_at ?? 0
          }
        })
        return { calls, deletedAt, size }
      })
      const session = about.get(id)
      if (session && size.rows > 0) listed.push({ ...session, runs: calls.size, steps: size.rows, bytes: size.bytes, deletedAt })
      await turnForOthers()
    }
    return listed
  }

  private async unmoved<T>(walk: () => Promise<T>): Promise<T> {
    for (;;) {
      const before = this.slicesMoved
      const walked = await walk()
      if (this.slicesMoved === before) return walked
    }
  }

  private inMovingSlices(step: () => boolean): Promise<void> {
    return inSlices(this.db.transaction(() => {
      this.slicesMoved++
      return step()
    }))
  }

  async trash(sessionId: string, now = Date.now(), chunk = SLICE): Promise<{ steps: number; bytes: number } | null> {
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
      `SELECT rowid, octet_length(payload) as bytes FROM subagent_messages
        WHERE session_id = ? AND trashed_at IS NULL AND rowid <= ? LIMIT ?`,
    )
    const mark = this.db.prepare(`UPDATE subagent_messages SET trashed_at = ? WHERE rowid = ?`)
    const moved = { steps: 0, bytes: 0 }
    await this.inMovingSlices(() => {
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

  async restore(sessionId: string, chunk = SLICE): Promise<boolean> {
    if (!this.hasTrashed(sessionId)) return false
    const pick = this.db.prepare<unknown[], { rowid: number }>(`SELECT rowid FROM subagent_messages WHERE session_id = ? AND trashed_at IS NOT NULL LIMIT ?`)
    const unmark = this.db.prepare(`UPDATE subagent_messages SET trashed_at = NULL WHERE rowid = ?`)
    await this.inMovingSlices(() => {
      const rows = pick.all(sessionId, chunk)
      for (const r of rows) unmark.run(r.rowid)
      return rows.length < chunk
    })
    return true
  }

  async purge(sessionId: string, upTo: number, chunk = SLICE): Promise<boolean> {
    if (!this.hasTrashed(sessionId, upTo)) return false
    const pick = this.db.prepare<unknown[], { rowid: number }>(
      `SELECT rowid FROM subagent_messages WHERE session_id = ? AND trashed_at IS NOT NULL AND trashed_at <= ? LIMIT ?`,
    )
    const drop = this.db.prepare(`DELETE FROM subagent_messages WHERE rowid = ?`)
    let stopped = false
    await this.inMovingSlices(() => {
      if (!this.isLive(sessionId)) {
        stopped = true
        return true
      }
      const rows = pick.all(sessionId, upTo, chunk)
      for (const r of rows) drop.run(r.rowid)
      return rows.length < chunk
    })
    return !stopped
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
}
