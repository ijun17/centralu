import { oneRow } from './rows.js'
import type Database from 'better-sqlite3'
import type { AgentUse } from '@cc/protocol'

const CHAIN_ROWS_MAX = 500

export type AppRunRecord = {
  id: string
  projectId: string | null
  appId: string
  kind: string
  tool: string
  callerKind: string
  callerSessionId: string | null
  parentRunId: string | null
  status: string
  durationMs: number | null
  argsDigest: string
  argsSummary: string
  error: string | null
  createdAt: number
  sessionId: string | null
}

export class AppRunRecords {
  constructor(private readonly db: Database.Database) {}

  beginAppRun(r: AppRunRecord): void {
    this.db
      .prepare(
        `INSERT INTO app_runs (id, project_id, app_id, kind, tool, caller_kind, caller_session_id, parent_run_id,
                               status, duration_ms, args_digest, args_summary, error, created_at, session_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        r.id, r.projectId, r.appId, r.kind, r.tool, r.callerKind, r.callerSessionId, r.parentRunId,
        r.status, r.durationMs, r.argsDigest, r.argsSummary, r.error, r.createdAt, r.sessionId,
      )
  }

  linkAppRunSession(id: string, sessionId: string): void {
    this.db.prepare(`UPDATE app_runs SET session_id = ? WHERE id = ?`).run(sessionId, id)
  }

  endAppRun(
    id: string,
    end: {
      status: string
      durationMs: number
      error: string | null
      tokens?: { input: number; output: number } | null
      agent?: { request: string; answer: string | null; output: string | null } | null
    },
  ): void {
    this.db
      .prepare(
        `UPDATE app_runs SET status = ?, duration_ms = ?, error = ?, tokens_in = ?, tokens_out = ?,
                             request = coalesce(?, request), answer = coalesce(?, answer), output = coalesce(?, output) WHERE id = ?`,
      )
      .run(
        end.status, end.durationMs, end.error, end.tokens?.input ?? null, end.tokens?.output ?? null,
        end.agent?.request ?? null, end.agent?.answer ?? null, end.agent?.output ?? null, id,
      )
  }

  appRun(id: string): (AppRunRecord & { tokens: { input: number; output: number } | null; request: string | null; answer: string | null; output: string | null }) | null {
    const r = this.db
      .prepare<unknown[], (AppRunRecord & { tokensIn: number | null; tokensOut: number | null; request: string | null; answer: string | null; output: string | null })>(
        `SELECT id, project_id as projectId, app_id as appId, kind, tool, caller_kind as callerKind,
                caller_session_id as callerSessionId, parent_run_id as parentRunId, status, duration_ms as durationMs,
                args_digest as argsDigest, args_summary as argsSummary, error, created_at as createdAt, session_id as sessionId,
                tokens_in as tokensIn, tokens_out as tokensOut, request, answer, output
         FROM app_runs WHERE id = ?`,
      )
      .get(id)
    if (!r) return null
    const { tokensIn, tokensOut, ...rest } = r
    return { ...rest, tokens: tokensIn === null ? null : { input: tokensIn, output: tokensOut ?? 0 } }
  }

  appAgentUse(projectId: string | null, appId: string, since: number): AgentUse {
    const r = oneRow(
      this.db
      .prepare<unknown[], { runs: number; durationMs: number; counted: number; input: number; output: number }>(
        `SELECT COUNT(*) as runs, COALESCE(SUM(duration_ms), 0) as durationMs, COUNT(tokens_in) as counted,
                COALESCE(SUM(tokens_in), 0) as input, COALESCE(SUM(tokens_out), 0) as output
         FROM app_runs
         WHERE app_id = ? AND project_id IS ? AND kind = 'broker' AND tool = 'run_agent' AND (session_id IS NOT NULL OR request IS NOT NULL) AND created_at >= ?`,
      )
      .get(appId, projectId, since),
    )
    return { runs: r.runs, durationMs: r.durationMs, tokens: r.counted > 0 ? { input: r.input, output: r.output } : null }
  }

  keepAppRunFailure(f: { runId: string; projectId: string | null; appId: string; args: string; result: string | null; createdAt: number }, keep: number): void {
    const tx = this.db.transaction(() => {
      this.db
        .prepare(`INSERT OR REPLACE INTO app_run_failures (run_id, project_id, app_id, args, result, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(f.runId, f.projectId, f.appId, f.args, f.result, f.createdAt)
      this.db
        .prepare(
          `DELETE FROM app_run_failures WHERE app_id = ? AND project_id IS ? AND run_id NOT IN (
             SELECT run_id FROM app_run_failures WHERE app_id = ? AND project_id IS ? ORDER BY created_at DESC, rowid DESC LIMIT ?
           )`,
        )
        .run(f.appId, f.projectId, f.appId, f.projectId, keep)
    })
    tx()
  }

  listAppRuns(
    projectId: string | null,
    appId: string,
    limit: number,
  ): (AppRunRecord & { tokens: { input: number; output: number } | null; failure: { args: string; result: string | null } | null; kept: boolean })[] {
    const rows = this.db
      .prepare<unknown[], (AppRunRecord & {
      tokensIn: number | null
      tokensOut: number | null
      failureArgs: string | null
      failureResult: string | null
      kept: number
      seq: number
      isRoot: number
    })>(
        `WITH RECURSIVE
           roots(id) AS (
             SELECT r.id FROM app_runs r
             WHERE r.app_id = ? AND r.project_id IS ?
               AND NOT EXISTS (SELECT 1 FROM app_runs p WHERE p.id = r.parent_run_id AND p.app_id = r.app_id AND p.project_id IS r.project_id)
             ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?
           ),
           chain(id) AS (
             SELECT id FROM roots
             UNION
             SELECT c.id FROM app_runs c JOIN chain ON c.parent_run_id = chain.id
           )
         SELECT r.id, r.project_id as projectId, r.app_id as appId, r.kind, r.tool, r.caller_kind as callerKind,
                r.caller_session_id as callerSessionId, r.parent_run_id as parentRunId, r.status,
                r.duration_ms as durationMs, r.args_digest as argsDigest, r.args_summary as argsSummary,
                r.error, r.created_at as createdAt, r.session_id as sessionId, r.tokens_in as tokensIn, r.tokens_out as tokensOut,
                f.args as failureArgs, f.result as failureResult,
                /* the record of a deleted app-agent session (#378), in the archive */
                EXISTS (SELECT 1 FROM app_run_records k WHERE k.run_id = r.id) as kept,
                r.rowid as seq, r.id IN (SELECT id FROM roots) as isRoot
         FROM app_runs r LEFT JOIN app_run_failures f ON f.run_id = r.id
         WHERE r.id IN (SELECT id FROM chain)
         ORDER BY isRoot DESC, r.created_at DESC, r.rowid DESC LIMIT ?`,
      )
      .all(appId, projectId, limit, limit + CHAIN_ROWS_MAX)
    rows.sort((a, b) => b.createdAt - a.createdAt || b.seq - a.seq)
    return rows.map(({ failureArgs, failureResult, tokensIn, tokensOut, kept, seq: _seq, isRoot: _isRoot, ...r }) => ({
      ...r,
      kept: !!kept,
      tokens: tokensIn === null ? null : { input: tokensIn, output: tokensOut ?? 0 },
      failure: failureArgs === null ? null : { args: failureArgs, result: failureResult },
    }))
  }

  pruneAppRuns(before: number): number {
    const tx = this.db.transaction(() => {
      this.db.prepare(`DELETE FROM app_run_messages WHERE run_id IN (SELECT run_id FROM app_run_records WHERE started_at < ?)`).run(before)
      this.db.prepare(`DELETE FROM app_run_subagent_messages WHERE run_id IN (SELECT run_id FROM app_run_records WHERE started_at < ?)`).run(before)
      this.db.prepare(`DELETE FROM app_run_records WHERE started_at < ?`).run(before)
      this.db.prepare(`DELETE FROM app_run_failures WHERE created_at < ?`).run(before)
      return this.db.prepare(`DELETE FROM app_runs WHERE created_at < ?`).run(before).changes
    })
    return tx()
  }

  settleUnfinishedAppRuns(error: string): number {
    return this.db.prepare(`UPDATE app_runs SET status = 'error', error = ? WHERE status = 'running'`).run(error).changes
  }
}
