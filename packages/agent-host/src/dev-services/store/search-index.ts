import type Database from 'better-sqlite3'
import { errorMessage, type StoredMessage } from '@cc/protocol'
import { asObj } from '../../kernel/json-value.js'
import { parseJson } from '../../kernel/json.js'

export const INDEXED_KINDS: ReadonlySet<string> = new Set(['text', 'reasoning'])

export function indexedText(kind: string, payload: string): string {
  if (!INDEXED_KINDS.has(kind)) return ''
  const p = asObj(parseJson(payload))
  return typeof p.text === 'string' ? p.text : ''
}

export class SearchIndex {
  constructor(private readonly db: Database.Database) {}

  put(rowid: number, m: StoredMessage, payload: string): void {
    const body = indexedText(m.kind, payload)
    if (body) this.db.prepare(`INSERT OR REPLACE INTO messages_fts (rowid, body, session_id, seq) VALUES (?, ?, ?, ?)`).run(rowid, body, m.sessionId, m.seq)
    else this.drop(rowid)
  }

  private drop(rowid: number): void {
    this.db.prepare(`DELETE FROM messages_fts WHERE rowid = ?`).run(rowid)
  }

  takeOut(rows: readonly { rowid: number }[]): void {
    try {
      this.db.transaction(() => rows.forEach(({ rowid }) => this.drop(rowid)))()
    } catch (e) {
      console.error(`[store] left in the search index: ${errorMessage(e)}`)
    }
  }
}
