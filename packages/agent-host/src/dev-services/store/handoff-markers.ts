import type Database from 'better-sqlite3'
import { asObj } from '../../kernel/json-value.js'
import { parseJson } from '../../kernel/json.js'

function handoffFrom(payload: string): string | null {
  const p = asObj(parseJson(payload))
  return p.type === 'handoff' && typeof p.fromSessionId === 'string' && p.fromSessionId ? p.fromSessionId : null
}

export class HandoffMarkers {
  constructor(private readonly db: Database.Database) {}

  handoffPredecessors(): Set<string> {
    const rows = this.db
      .prepare<unknown[], { payload: string }>(
        `/* includes the archive: an archived successor keeps its note */
         SELECT m.payload as payload FROM messages m JOIN sessions s ON s.id = m.session_id WHERE m.kind = 'marker'`,
      )
      .all()
    const out = new Set<string>()
    for (const r of rows) {
      const from = handoffFrom(r.payload)
      if (from) out.add(from)
    }
    return out
  }

  handoffHeirs(fromSessionId: string): { sessionId: string; trashed: boolean }[] {
    const rows = this.db
      .prepare<unknown[], { sessionId: string; trashed: number }>(
        `SELECT m.session_id as sessionId, MAX(m.ts) as ts, s.deleted_at IS NOT NULL as trashed
           FROM messages m JOIN sessions s ON s.id = m.session_id
          WHERE m.kind = 'marker'
            AND CASE WHEN json_valid(m.payload)
                  THEN json_extract(m.payload, '$.type') = 'handoff' AND json_extract(m.payload, '$.fromSessionId') = ?
                  ELSE 0 END
          GROUP BY m.session_id ORDER BY ts DESC`,
      )
      .all(fromSessionId)
    return rows.map((r) => ({ sessionId: r.sessionId, trashed: !!r.trashed }))
  }

  liveHeir(sessionId: string, isLive: (id: string) => boolean): string | null {
    const seen = new Set([sessionId])
    let generation = [sessionId]
    while (generation.length) {
      const heirs = generation.flatMap((at) => this.handoffHeirs(at)).filter((h) => !seen.has(h.sessionId))
      for (const h of heirs) seen.add(h.sessionId)
      const live = heirs.find((h) => !h.trashed && isLive(h.sessionId))
      if (live) return live.sessionId
      generation = heirs.map((h) => h.sessionId)
    }
    return null
  }

  predecessorOf(sessionId: string): string | null {
    const row = this.db
      .prepare<unknown[], { from: unknown }>(
        `SELECT json_extract(payload, '$.fromSessionId') as "from" FROM messages
          WHERE session_id = ? AND kind = 'marker' AND json_valid(payload) AND json_extract(payload, '$.type') = 'handoff'
          ORDER BY seq DESC LIMIT 1`,
      )
      .get(sessionId)
    return typeof row?.from === 'string' && row.from ? row.from : null
  }

  lineage(sessionId: string, max = 12): string[] {
    const out: string[] = []
    const seen = new Set([sessionId])
    for (let at = sessionId; out.length < max; ) {
      const from = this.predecessorOf(at)
      if (!from || seen.has(from)) break
      const here = this.projectOf(at)
      if (here === null || this.projectOf(from) !== here) break
      out.push(from)
      seen.add(from)
      at = from
    }
    return out
  }

  archivedChildOf(sessionId: string, starters: readonly string[]): boolean {
    if (starters.length === 0) return false
    const row = this.db
      .prepare<unknown[], { askedBy: unknown }>(`SELECT asked_by_session_id as askedBy FROM sessions WHERE id = ? AND deleted_at IS NOT NULL AND is_assistant = 0`)
      .get(sessionId)
    return typeof row?.askedBy === 'string' && starters.includes(row.askedBy)
  }

  projectOf(sessionId: string): string | null {
    const row = this.db
      .prepare<unknown[], { project: unknown }>(
        `SELECT COALESCE(project_id, CASE WHEN json_valid(trash) THEN json_extract(trash, '$.projectId') END) as project FROM sessions WHERE id = ?`,
      )
      .get(sessionId)
    return typeof row?.project === 'string' && row.project ? row.project : null
  }

  hasNotice(sessionId: string, text: string): boolean {
    const rows = this.db
      .prepare<unknown[], { payload: string }>(`SELECT payload FROM messages WHERE session_id = ? AND kind = 'marker'`)
      .all(sessionId)
    return rows.some((r) => {
      const p = asObj(parseJson(r.payload))
      return p.type === 'notice' && p.text === text
    })
  }

  inheritsHandoff(sessionId: string): boolean {
    const rows = this.db
      .prepare<unknown[], { payload: string }>(`SELECT payload FROM messages WHERE session_id = ? AND kind = 'marker'`)
      .all(sessionId)
    return rows.some((r) => handoffFrom(r.payload) !== null)
  }
}
