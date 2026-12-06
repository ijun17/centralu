import type Database from 'better-sqlite3'
import type { Store } from '../store.js'

/**
 * The record an older build kept of a deleted app-agent session (#378): its run's row as it ended and a copy of its messages
 * and subagent steps. No build writes one now (design §7: an app's session is never deleted by Centralu), and the records
 * kept before are still listed, read and purged, which is what a test seeds this for.
 */
export function keepOldRun(store: Store, r: { runId: string; sessionId: string; sessionName: string; appName: string; projectName: string | null; tool: string; keptAt: number }): void {
  const db = (store as unknown as { db: Database.Database }).db
  db.prepare(
    `INSERT INTO app_run_records
       (run_id, project_id, project_name, app_id, app_name, session_id, session_name, tool, status, duration_ms,
        tokens_in, tokens_out, request, answer, output, started_at, kept_at)
     SELECT id, project_id, ?, app_id, ?, ?, ?, ?, status, duration_ms, tokens_in, tokens_out,
            coalesce(request, ''), coalesce(answer, ''), output, created_at, ?
     FROM app_runs WHERE id = ?`,
  ).run(r.projectName, r.appName, r.sessionId, r.sessionName, r.tool, r.keptAt, r.runId)
  db.prepare(`INSERT INTO app_run_messages (run_id, seq, role, kind, payload, ts) SELECT ?, seq, role, kind, payload, ts FROM messages WHERE session_id = ?`).run(r.runId, r.sessionId)
  db.prepare(
    `INSERT INTO app_run_subagent_messages (run_id, parent_call_id, seq, role, kind, payload, ts)
     SELECT ?, parent_call_id, seq, role, kind, payload, ts FROM subagent_messages WHERE session_id = ? AND trashed_at IS NULL`,
  ).run(r.runId, r.sessionId)
}
