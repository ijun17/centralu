import type Database from 'better-sqlite3'
import type { StoredMessage } from '@cc/protocol'
import type { Store } from './store.js'
import { readRows } from './store/messages.js'

export function storedRows(store: Store, sessionId: string, launch?: string): StoredMessage[] {
  const db = (store as unknown as { db: Database.Database }).db
  const raw = launch === undefined
    ? db.prepare(`SELECT session_id as sessionId, seq, role, kind, payload, ts FROM messages WHERE session_id = ? ORDER BY seq`).all(sessionId)
    : db.prepare(`SELECT session_id as sessionId, seq, role, kind, payload, ts FROM subagent_messages WHERE session_id = ? AND parent_call_id = ? ORDER BY seq`).all(sessionId, launch)
  return readRows(raw as (StoredMessage & { payload: string })[])
}
