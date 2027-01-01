import { asObj, isObj } from '../../kernel/json-value.js'
import { oneRow } from './rows.js'
import type Database from 'better-sqlite3'
import { CONTINUE_WORDS, type StoredMessage } from '@cc/protocol'
import { parseJson } from '../../kernel/json.js'
import type { Os, SqliteReads } from '../../os/port.js'
import { MAY_STOP } from '../../os/worker-reads.js'
import { INDEXED_KINDS, indexedText } from './search-index.js'

const OUT_OF_TRASH = `session_id NOT IN (SELECT id FROM sessions WHERE deleted_at IS NOT NULL)`

const CARD_PAYLOAD = `CASE WHEN kind IN ('tool_call', 'tool_result') AND json_valid(payload) THEN json_remove(payload, '$.input', '$.output') ELSE payload END as payload`

const OPEN_CALL_ROWS = 600

const phrase = (words: string) => `"${words.replace(/"/g, '""')}"`

type Place = { sessionId: string; seq: number }

export function readRows(raw: (StoredMessage & { payload: string })[]): StoredMessage[] {
  return raw.map((r) => {
    const payload = parseJson(r.payload)
    return { ...r, payload: payload === undefined ? {} : payload }
  })
}

function readsOnItsOwn(db: Database.Database): SqliteReads {
  db.function(MAY_STOP, { varargs: true }, () => 1)
  return { all: async <Row>(sql: string, args: readonly unknown[]) => db.prepare<unknown[], Row>(sql).all(...args), stop: async () => {} }
}

export class MessageRecords {
  private readonly reads: SqliteReads

  constructor(
    private readonly db: Database.Database,
    path: string,
    os: Pick<Os, 'sqlite'>,
  ) {
    this.reads = path === ':memory:' ? readsOnItsOwn(db) : os.sqlite.onWorker(path)
  }

  stopSearches(): Promise<void> {
    return this.reads.stop()
  }

  appendMessages(msgs: StoredMessage[]): void {
    const stmt = this.db.prepare(
      `INSERT INTO messages (session_id, seq, role, kind, payload, ts) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id, seq) DO UPDATE SET role = excluded.role, kind = excluded.kind,
         payload = excluded.payload, ts = excluded.ts`,
    )
    const rowidOf = this.db.prepare<unknown[], { rowid: number }>(`SELECT rowid FROM messages WHERE session_id = ? AND seq = ?`)
    const fts = this.db.prepare(
      `INSERT OR REPLACE INTO messages_fts (rowid, body, session_id, seq) VALUES (?, ?, ?, ?)`,
    )
    const dropFts = this.db.prepare(`DELETE FROM messages_fts WHERE rowid = ?`)
    const tx = this.db.transaction((rows: StoredMessage[]) => {
      for (const m of rows) {
        const payload = JSON.stringify(m.payload)
        stmt.run(m.sessionId, m.seq, m.role, m.kind, payload, m.ts)
        const body = indexedText(m.kind, payload)
        const rid = rowidOf.get(m.sessionId, m.seq)?.rowid
        if (rid === undefined) continue
        if (body) {
          fts.run(rid, body, m.sessionId, m.seq)
        } else {
          dropFts.run(rid)
        }
      }
    })
    tx(msgs)
  }

  async searchMessages(query: string, limit = 50): Promise<(Place & { body: string })[]> {
    const found = await this.placesOf(query, limit, true)
    const live = this.db.prepare<unknown[], { body: string }>(`SELECT body FROM messages_fts WHERE rowid = ? AND session_id = ? AND seq = ? AND ${OUT_OF_TRASH}`)
    return found.flatMap(({ rowid, sessionId, seq }) => {
      const row = live.get(rowid, sessionId, seq)
      return row ? [{ sessionId, seq, body: row.body }] : []
    })
  }

  async placesOf(query: string, limit = -1, first = false): Promise<(Place & { rowid: number })[]> {
    const q = query.trim()
    if (!q || q.includes('\0')) return []
    const [holds, wanted, order] = [...q].length < 3 ? ['body LIKE ?', `%${q}%`, 'seq DESC'] : ['messages_fts MATCH ?', phrase(q), 'rank']
    return this.reads.all<Place & { rowid: number }>(
      `SELECT rowid, session_id as sessionId, seq FROM messages_fts
        WHERE ${MAY_STOP}(rowid) AND ${holds} AND ${OUT_OF_TRASH} ORDER BY ${order} LIMIT ?`,
      [wanted, limit],
      first,
    )
  }

  async searchSession(sessionId: string, query: string): Promise<Place[]> {
    const q = query.trim()
    if (!q) return []
    const kinds = [...INDEXED_KINDS]
    return this.reads.all<Place>(
      `SELECT session_id as sessionId, seq FROM messages
        WHERE session_id = ? AND ${MAY_STOP}(rowid) AND kind IN (${kinds.map(() => '?').join(',')})
          AND json_valid(payload) AND json_extract(payload, '$.text') LIKE ? ESCAPE '\\'
        ORDER BY seq DESC`,
      [sessionId, ...kinds, `%${q.replace(/[\\%_]/g, '\\$&')}%`],
    )
  }

  loadMessages(sessionId: string, limit = 200, beforeSeq?: number, role?: StoredMessage['role']): StoredMessage[] {
    const raw = this.db
      .prepare<unknown[], (StoredMessage & { payload: string })>(
        `SELECT session_id as sessionId, seq, role, kind, ${CARD_PAYLOAD}, ts FROM messages
         WHERE session_id = ? AND seq < ? AND (? IS NULL OR role = ?) ORDER BY seq DESC LIMIT ?`,
      )
      .all(sessionId, beforeSeq ?? Number.MAX_SAFE_INTEGER, role ?? null, role ?? null, limit)
    return readRows(raw.reverse())
  }

  indexedReplyTexts(sessionId: string, holding: string): string[] {
    return this.textsOf(
      `WITH found AS MATERIALIZED (SELECT rowid AS id FROM messages_fts WHERE messages_fts MATCH ?)
       SELECT payload FROM messages WHERE role = 'assistant' AND kind = 'text'
         AND rowid IN (SELECT m.rowid FROM messages m CROSS JOIN found ON id = m.rowid WHERE m.session_id = ?)`,
      [phrase(holding), sessionId],
    )
  }

  replyTextsContaining(sessionId: string, needle: string): string[] {
    const escaped = JSON.stringify(needle).slice(1, -1)
    return this.textsOf(
      `SELECT payload FROM messages
         WHERE session_id = ? AND role = 'assistant' AND kind = 'text' AND instr(payload, ?) > 0
       UNION ALL
       SELECT payload FROM subagent_messages
         WHERE session_id = ? AND trashed_at IS NULL AND role = 'assistant' AND kind = 'text' AND instr(payload, ?) > 0`,
      [sessionId, escaped, sessionId, escaped],
    )
  }

  private textsOf(sql: string, args: string[]): string[] {
    const texts = this.db.prepare<unknown[], { payload: string }>(sql).all(...args).map(({ payload }) => asObj(parseJson(payload)).text)
    return texts.filter((text) => typeof text === 'string')
  }

  loadMessagesFrom(sessionId: string, afterSeq: number, limit = 20): StoredMessage[] {
    const raw = this.db
      .prepare<unknown[], (StoredMessage & { payload: string })>(
        `SELECT session_id as sessionId, seq, role, kind, ${CARD_PAYLOAD}, ts FROM messages
         WHERE session_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`,
      )
      .all(sessionId, afterSeq, limit)
    return readRows(raw)
  }

  loadUserRowsFrom(sessionId: string, afterSeq: number): StoredMessage[] {
    const raw = this.db
      .prepare<unknown[], (StoredMessage & { payload: string })>(
        `SELECT session_id as sessionId, seq, role, kind, ${CARD_PAYLOAD}, ts FROM messages
         WHERE session_id = ? AND seq > ? AND role = 'user' ORDER BY seq ASC`,
      )
      .all(sessionId, afterSeq)
    return readRows(raw)
  }

  upsertMessageNoIndex(m: StoredMessage): void {
    this.db
      .prepare(
        `INSERT INTO messages (session_id, seq, role, kind, payload, ts) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, seq) DO UPDATE SET role = excluded.role, kind = excluded.kind,
           payload = excluded.payload, ts = excluded.ts`,
      )
      .run(m.sessionId, m.seq, m.role, m.kind, JSON.stringify(m.payload), m.ts)
  }

  appendSubagentMessage(
    sessionId: string,
    parentCallId: string,
    m: Pick<StoredMessage, 'role' | 'kind' | 'payload' | 'ts'>,
  ): number {
    const next = this.db.prepare<unknown[], { seq: number }>(
      `SELECT COALESCE(MAX(seq), 0) + 1 as seq FROM subagent_messages WHERE session_id = ? AND parent_call_id = ?`,
    )
    const put = this.db.prepare(
      `INSERT INTO subagent_messages (session_id, parent_call_id, seq, role, kind, payload, ts) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    return this.db.transaction((): number => {
      const { seq } = oneRow(next.get(sessionId, parentCallId))
      put.run(sessionId, parentCallId, seq, m.role, m.kind, JSON.stringify(m.payload), m.ts)
      return seq
    })()
  }

  loadSubagentMessages(
    sessionId: string,
    parentCallId: string,
    opts: { afterSeq?: number; limit?: number } = {},
  ): StoredMessage[] {
    const raw = this.db
      .prepare<unknown[], (StoredMessage & { payload: string })>(
        `SELECT session_id as sessionId, seq, role, kind, ${CARD_PAYLOAD}, ts FROM subagent_messages
         WHERE session_id = ? AND parent_call_id = ? AND seq > ? AND trashed_at IS NULL ORDER BY seq ASC LIMIT ?`,
      )
      .all(sessionId, parentCallId, opts.afterSeq ?? 0, opts.limit ?? -1)
    return readRows(raw)
  }

  toolCall(sessionId: string, callId: string, parentCallId?: string) {
    const rows = parentCallId === undefined ? 'messages WHERE' : 'subagent_messages WHERE parent_call_id = @parentCallId AND trashed_at IS NULL AND'
    const row = this.db
      .prepare<unknown[], { payload: string; ts: number }>(`SELECT payload, ts FROM ${rows} session_id = @sessionId AND kind = 'tool_call' AND json_valid(payload) AND json_extract(payload, '$.callId') = @callId ORDER BY seq DESC LIMIT 1`)
      .get({ sessionId, callId, parentCallId })
    const payload = row ? parseJson(row.payload) : undefined
    return row && isObj(payload) ? { ts: row.ts, payload } : undefined
  }

  openCalls(sessionId: string): string[] {
    const ids = (kind: string) =>
      `SELECT json_extract(payload, '$.callId') AS id FROM messages WHERE session_id = @sessionId AND seq > (SELECT MAX(seq) FROM messages WHERE session_id = @sessionId) - ${OPEN_CALL_ROWS} AND kind = '${kind}' AND json_valid(payload) AND id IS NOT NULL`
    return this.db
      .prepare<unknown[], string>(`${ids('tool_call')} AND id NOT IN (${ids('tool_result')}) ORDER BY seq`)
      .pluck()
      .all({ sessionId })
  }

  personWroteSince(sessionId: string, since: number): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM messages
           WHERE session_id = ? AND ts > ? AND role = 'user' AND kind = 'text' AND json_valid(payload) AND json_extract(payload, '$.byPerson') = 1
             AND json_type(payload, '$.from') IS NULL AND json_type(payload, '$.fromApp') IS NULL AND json_type(payload, '$.fromScript') IS NULL
             AND ltrim(COALESCE(json_extract(payload, '$.text'), '')) NOT LIKE '/%' AND COALESCE(json_extract(payload, '$.text'), '') <> ?
           LIMIT 1`,
        )
        .get(sessionId, since, CONTINUE_WORDS) !== undefined
    )
  }

  hasAgentRows(sessionId: string, after = -1): boolean {
    return (
      this.db
        .prepare<unknown[], { n: number }>(
          `SELECT 1 AS n FROM messages WHERE session_id = ? AND seq > ? AND (role = 'assistant' OR (role <> 'user' AND kind IN ('tool_call', 'tool_result', 'approval', 'image', 'reasoning', 'app_view'))) LIMIT 1`,
        )
        .get(sessionId, after) !== undefined
    )
  }

  shownMail(sessionId: string, mailIds: readonly string[]): string[] {
    return this.db
      .prepare<unknown[], { id: string }>(
        `SELECT DISTINCT l.value AS id FROM json_each(?) l JOIN messages m ON instr(m.payload, '"messageId":' || json_quote(l.value)) > 0
         WHERE m.session_id = ? AND m.kind = 'marker' AND instr(m.payload, '"sent":true') = 0`,
      )
      .all(JSON.stringify(mailIds), sessionId)
      .map((r) => r.id)
  }

  mailRow(sessionId: string, mailId: string): number | null {
    const row = this.db
      .prepare<unknown[], { seq: number }>(
        `SELECT seq FROM messages WHERE session_id = ? AND kind = 'marker' AND instr(payload, '"messageId":' || json_quote(?)) > 0 ORDER BY seq LIMIT 1`,
      )
      .get(sessionId, mailId)
    return row?.seq ?? null
  }

  nextSeq(sessionId: string): number {
    const row = oneRow(this.db.prepare<unknown[], { m: number }>(`SELECT COALESCE(MAX(seq), 0) as m FROM messages WHERE session_id = ?`).get(sessionId))
    return row.m + 1
  }
}

export type ReportLink = { sessionId: string | null; projectId: string | null }

export class ReportLinkRecords {
  constructor(private readonly db: Database.Database) {}

  link(name: string, sessionId: string, projectId: string | null, at: number): boolean {
    return this.db.prepare(`INSERT OR IGNORE INTO report_links (name, session_id, project_id, linked_at) VALUES (?, ?, ?, ?)`).run(name, sessionId, projectId, at).changes > 0
  }

  all(): Map<string, ReportLink> {
    const rows = this.db
      .prepare<[], { name: string; sessionId: string | null; projectId: string | null }>(`SELECT name, session_id AS sessionId, project_id AS projectId FROM report_links`)
      .all()
    return new Map(rows.map((r) => [r.name, { sessionId: r.sessionId, projectId: r.projectId }]))
  }

  keepOnly(names: readonly string[]): void {
    const kept = new Set(names)
    const gone = [...this.all().keys()].filter((name) => !kept.has(name))
    const drop = this.db.prepare(`DELETE FROM report_links WHERE name = ?`)
    this.db.transaction(() => gone.forEach((name) => drop.run(name)))()
  }
}
