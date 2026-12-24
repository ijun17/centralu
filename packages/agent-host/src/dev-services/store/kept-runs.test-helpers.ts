import type Database from 'better-sqlite3'
import type { Store } from '../store.js'

export function keepOldRun(store: Store, r: { runId: string; sessionId: string; sessionName: string; appName: string; projectName: string | null; tool: string; keptAt: number }): void {
  const db = (store as unknown as { db: Database.Database }).db
  db.prepare(
    `INSERT INTO miniapp_run_records
       (run_id, project_id, project_name, miniapp_id, miniapp_name, session_id, session_name, tool, status, duration_ms,
        tokens_in, tokens_out, request, answer, output, started_at, kept_at)
     SELECT id, project_id, ?, miniapp_id, ?, ?, ?, ?, status, duration_ms, tokens_in, tokens_out,
            coalesce(request, ''), coalesce(answer, ''), output, created_at, ?
     FROM miniapp_runs WHERE id = ?`,
  ).run(r.projectName, r.appName, r.sessionId, r.sessionName, r.tool, r.keptAt, r.runId)
  db.prepare(`INSERT INTO miniapp_run_messages (run_id, seq, role, kind, payload, ts) SELECT ?, seq, role, kind, payload, ts FROM messages WHERE session_id = ?`).run(r.runId, r.sessionId)
  db.prepare(
    `INSERT INTO miniapp_run_subagent_messages (run_id, parent_call_id, seq, role, kind, payload, ts)
     SELECT ?, parent_call_id, seq, role, kind, payload, ts FROM subagent_messages WHERE session_id = ? AND trashed_at IS NULL`,
  ).run(r.runId, r.sessionId)
}
