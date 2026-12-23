import type Database from 'better-sqlite3'
import type { StoredMessage } from '@cc/protocol'
import { readRows } from './messages.js'

const REQUEST_PREVIEW_CHARS = 300

export type KeptRunRow = {
  runId: string
  projectId: string | null
  projectName: string | null
  appId: string
  appName: string
  sessionId: string
  sessionName: string
  tool: string
  status: string
  durationMs: number | null
  tokens: { input: number; output: number } | null
  requestPreview: string
  startedAt: number
  keptAt: number
  messages: number
  bytes: number
}

export function deleteKeptRuns(db: Database.Database, which: 'run_id = ?' | 'started_at < ?', value: string | number): number {
  for (const table of ['miniapp_run_messages', 'miniapp_run_subagent_messages']) {
    db.prepare(`DELETE FROM ${table} WHERE run_id IN (SELECT run_id FROM miniapp_run_records WHERE ${which})`).run(value)
  }
  return db.prepare(`DELETE FROM miniapp_run_records WHERE ${which}`).run(value).changes
}

export class KeptRuns {
  constructor(private readonly db: Database.Database) {}

  listKeptRuns(): KeptRunRow[] {
    const rows = this.db
      .prepare<unknown[], (Omit<KeptRunRow, 'tokens'> & { tokensIn: number | null; tokensOut: number | null })>(
        `SELECT k.run_id as runId, k.project_id as projectId, k.project_name as projectName, k.miniapp_id as appId,
                k.miniapp_name as appName, k.session_id as sessionId, k.session_name as sessionName, k.tool, k.status,
                k.duration_ms as durationMs, k.tokens_in as tokensIn, k.tokens_out as tokensOut,
                substr(k.request, 1, ${REQUEST_PREVIEW_CHARS}) as requestPreview, k.started_at as startedAt, k.kept_at as keptAt,
                (SELECT COUNT(*) FROM miniapp_run_messages m WHERE m.run_id = k.run_id) as messages,
                LENGTH(CAST(k.request AS BLOB)) + LENGTH(CAST(k.answer AS BLOB)) + COALESCE(LENGTH(CAST(k.output AS BLOB)), 0)
                  + COALESCE((SELECT SUM(LENGTH(CAST(m.payload AS BLOB))) FROM miniapp_run_messages m WHERE m.run_id = k.run_id), 0)
                  + COALESCE((SELECT SUM(LENGTH(CAST(m.payload AS BLOB))) FROM miniapp_run_subagent_messages m WHERE m.run_id = k.run_id), 0) as bytes
         FROM miniapp_run_records k ORDER BY k.kept_at DESC, k.rowid DESC`,
      )
      .all()
    return rows.map(({ tokensIn, tokensOut, ...r }) => ({ ...r, tokens: tokensIn === null ? null : { input: tokensIn, output: tokensOut ?? 0 } }))
  }

  readKeptRun(runId: string, limit: number, beforeSeq?: number): { request: string; answer: string; output: string | null; messages: StoredMessage[] } | null {
    const head = this.db.prepare<unknown[], { request: string; answer: string; output: string | null; sessionId: string }>(`SELECT request, answer, output, session_id as sessionId FROM miniapp_run_records WHERE run_id = ?`).get(runId)
    if (!head) return null
    const raw = this.db
      .prepare<unknown[], (StoredMessage & { payload: string })>(
        `SELECT ? as sessionId, seq, role, kind, payload, ts FROM miniapp_run_messages
         WHERE run_id = ? AND (? IS NULL OR seq < ?) ORDER BY seq DESC LIMIT ?`,
      )
      .all(head.sessionId, runId, beforeSeq ?? null, beforeSeq ?? null, limit)
    return { request: head.request, answer: head.answer, output: head.output, messages: readRows(raw.reverse()) }
  }

  purgeKeptRuns(runIds: readonly string[]): number {
    const tx = this.db.transaction((): number => {
      let gone = 0
      for (const id of runIds) {
        gone += deleteKeptRuns(this.db, 'run_id = ?', id)
        this.db.prepare(`UPDATE miniapp_runs SET request = '', answer = NULL, output = NULL WHERE id = ? AND request IS NOT NULL`).run(id)
      }
      return gone
    })
    return tx()
  }

  keptRunIds(): string[] {
    return this.db.prepare<unknown[], { runId: string }>(`SELECT run_id as runId FROM miniapp_run_records`).all().map((r) => r.runId)
  }
}

