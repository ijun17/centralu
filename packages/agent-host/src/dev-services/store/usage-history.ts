import type Database from 'better-sqlite3'
import { UsageSnapshot, type ToolName } from '@cc/protocol'
import { isFromTheFuture } from '../../kernel/usage-clock.js'
import { tryParseJson } from '../../kernel/json-value.js'
import { addCounts } from '../../kernel/count-maps.js'

export type StoredWindow = { id: string; scope: string | null; label: string; percent: number; resetsAt: number | null }

export type StoredReading = StoredWindow & { tool: ToolName; account: string; at: number }

export type UsageBucket = {
  hour: number
  sessionId: string
  projectId: string
  tool: ToolName
  model: string
  machine: string
  requests: number
  input: number
  cacheRead: number
  cacheWrite: number
  cacheWrite5m: number
  cacheWrite1h: number
  output: number
  rebuilds: number
  rebuildTokens: number
  causes: Record<string, number>
}

type BucketRow = {
  hour: number
  sessionId: string
  projectId: string
  tool: ToolName
  model: string
  machine: string
  requests: number
  input: number
  cacheRead: number
  cacheWrite: number
  cacheWrite5m: number
  cacheWrite1h: number
  output: number
  rebuilds: number
  rebuildTokens: number
  causes: string
}

const BUCKET_COLUMNS = `hour, session_id AS sessionId, project_id AS projectId, tool, model, machine, requests, input,
  cache_read AS cacheRead, cache_write AS cacheWrite, cache_write_5m AS cacheWrite5m, cache_write_1h AS cacheWrite1h,
  output, rebuilds, rebuild_tokens AS rebuildTokens, causes`

export class UsageRecords {
  constructor(private readonly db: Database.Database) {}

  addReadings(at: number, tool: ToolName, account: string, windows: readonly StoredWindow[]): number {
    const last = this.db.prepare<unknown[], { percent: number; resetsAt: number | null }>(
      `SELECT percent, resets_at AS resetsAt FROM usage_readings
        WHERE tool = ? AND account = ? AND window_id = ? AND scope = ? ORDER BY at DESC LIMIT 1`,
    )
    const insert = this.db.prepare(
      `INSERT OR REPLACE INTO usage_readings (tool, account, window_id, scope, label, at, percent, resets_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    let written = 0
    this.db.transaction(() => {
      for (const w of windows) {
        const scope = w.scope ?? ''
        const prev = last.get(tool, account, w.id, scope)
        if (prev && prev.percent === w.percent && sameReset(prev.resetsAt, w.resetsAt)) continue
        insert.run(tool, account, w.id, scope, w.label, at, w.percent, w.resetsAt)
        written++
      }
    })()
    return written
  }

  saveLocalTotals(tool: ToolName, totals: NonNullable<UsageSnapshot['totals']>, now: number = Date.now()): void {
    if (totals.asOf === undefined) return
    const kept = this.db.prepare<unknown[], { at: number }>(`SELECT at FROM usage_local_totals WHERE tool = ?`).get(tool)
    if (kept && kept.at > totals.asOf && !isFromTheFuture(kept.at, now)) return
    this.db
      .prepare(`INSERT INTO usage_local_totals (tool, at, totals) VALUES (?, ?, ?) ON CONFLICT(tool) DO UPDATE SET at = excluded.at, totals = excluded.totals`)
      .run(tool, totals.asOf, JSON.stringify(totals))
  }

  localTotals(tool: ToolName): NonNullable<UsageSnapshot['totals']> | null {
    const row = this.db.prepare<unknown[], { at: number; totals: string }>(`SELECT at, totals FROM usage_local_totals WHERE tool = ?`).get(tool)
    if (!row) return null
    const parsed = UsageSnapshot.shape.totals.safeParse(tryParseJson(row.totals))
    return parsed.success && parsed.data && parsed.data.asOf === row.at ? parsed.data : null
  }

  readings(from: number, to: number, tool?: ToolName): StoredReading[] {
    const rows = this.db
      .prepare<unknown[], Omit<StoredReading, 'scope'> & { scope: string }>(
        `SELECT tool, account, window_id AS id, scope, label, at, percent, resets_at AS resetsAt FROM usage_readings r
          WHERE (? IS NULL OR tool = ?)
            AND ((at >= ? AND at < ?)
              OR (at < ? AND at = (SELECT MAX(at) FROM usage_readings
                                    WHERE tool = r.tool AND account = r.account AND window_id = r.window_id AND scope = r.scope AND at < ?)))
          ORDER BY at`,
      )
      .all(tool ?? null, tool ?? null, from, to, from, from)
    return rows.map((r) => ({ ...r, scope: r.scope || null }))
  }

  addBuckets(buckets: readonly UsageBucket[]): void {
    if (buckets.length === 0) return
    const causesOf = this.db.prepare<unknown[], { causes: string }>(
      `SELECT causes FROM usage_buckets WHERE hour = ? AND session_id = ? AND project_id = ? AND tool = ? AND model = ? AND machine = ?`,
    )
    const upsert = this.db.prepare(
      `INSERT INTO usage_buckets (hour, session_id, project_id, tool, model, machine, requests, input, cache_read, cache_write,
                                  cache_write_5m, cache_write_1h, output, rebuilds, rebuild_tokens, causes)
       VALUES (@hour, @sessionId, @projectId, @tool, @model, @machine, @requests, @input, @cacheRead, @cacheWrite,
               @cacheWrite5m, @cacheWrite1h, @output, @rebuilds, @rebuildTokens, @causes)
       ON CONFLICT(hour, session_id, project_id, tool, model, machine) DO UPDATE SET
         requests = requests + excluded.requests, input = input + excluded.input, cache_read = cache_read + excluded.cache_read,
         cache_write = cache_write + excluded.cache_write, cache_write_5m = cache_write_5m + excluded.cache_write_5m,
         cache_write_1h = cache_write_1h + excluded.cache_write_1h, output = output + excluded.output,
         rebuilds = rebuilds + excluded.rebuilds, rebuild_tokens = rebuild_tokens + excluded.rebuild_tokens, causes = excluded.causes`,
    )
    this.db.transaction(() => {
      for (const b of buckets) {
        const old = causesOf.get(b.hour, b.sessionId, b.projectId, b.tool, b.model, b.machine)
        const causes = addCounts(parseCauses(old?.causes), b.causes)
        upsert.run({ ...b, causes: JSON.stringify(causes) })
      }
    })()
  }

  buckets(from: number, to: number, tool?: ToolName): UsageBucket[] {
    const rows = this.db
      .prepare<unknown[], BucketRow>(`SELECT ${BUCKET_COLUMNS} FROM usage_buckets WHERE hour >= ? AND hour < ? AND (? IS NULL OR tool = ?) ORDER BY hour`)
      .all(from, to, tool ?? null, tool ?? null)
    return rows.map((r) => ({ ...r, causes: parseCauses(r.causes) }))
  }

  firstHour(tool?: ToolName): number | null {
    const row = this.db.prepare<unknown[], { hour: number | null }>(`SELECT MIN(hour) AS hour FROM usage_buckets WHERE (? IS NULL OR tool = ?)`).get(tool ?? null, tool ?? null)
    return row?.hour ?? null
  }

  sweepOrphans(): void {
    this.db.prepare(`/* includes the archive: an archived session still has its row and keeps its buckets */
       DELETE FROM usage_buckets WHERE session_id NOT IN (SELECT id FROM sessions)`).run()
  }

  prune(before: number): void {
    this.db.prepare(`DELETE FROM usage_buckets WHERE hour < ?`).run(before)
    this.db.prepare(`DELETE FROM usage_readings WHERE at < ?`).run(before)
  }
}

const RESET_TOLERANCE_MS = 60_000

function sameReset(a: number | null, b: number | null): boolean {
  return a === null || b === null ? a === b : Math.abs(a - b) < RESET_TOLERANCE_MS
}

function parseCauses(text: string | undefined): Record<string, number> {
  const v = tryParseJson(text ?? '{}')
  const out: Record<string, number> = {}
  if (v && typeof v === 'object') for (const [k, n] of Object.entries(v)) if (typeof n === 'number') out[k] = n
  return out
}

