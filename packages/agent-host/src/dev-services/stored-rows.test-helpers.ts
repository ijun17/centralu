import type Database from 'better-sqlite3'
import { vi } from 'vitest'
import type { StoredMessage } from '@cc/protocol'
import type { Store } from './store.js'
import { readRows } from './store/messages.js'

const dbOf = (store: Store) => (store as unknown as { db: Database.Database }).db

export function plansOf(store: Store, read: () => unknown): string[] {
  const db = dbOf(store)
  const prepare = db.prepare.bind(db)
  const plans: string[] = []
  const spy = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
    const stmt = prepare(sql)
    if (!/^\s*SELECT/i.test(sql)) return stmt
    return new Proxy(stmt, {
      get(target, key) {
        if (key === 'all' || key === 'get') {
          return (...args: unknown[]) => {
            plans.push(...prepare<unknown[], { detail: string }>(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((p) => p.detail))
            return key === 'all' ? target.all(...args) : target.get(...args)
          }
        }
        const v: unknown = Reflect.get(target, key)
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
      },
    })
  })
  try {
    read()
  } finally {
    spy.mockRestore()
  }
  return plans
}

export function storedRows(store: Store, sessionId: string, launch?: string): StoredMessage[] {
  const db = dbOf(store)
  const raw = launch === undefined
    ? db.prepare(`SELECT session_id as sessionId, seq, role, kind, payload, ts FROM messages WHERE session_id = ? ORDER BY seq`).all(sessionId)
    : db.prepare(`SELECT session_id as sessionId, seq, role, kind, payload, ts FROM subagent_messages WHERE session_id = ? AND parent_call_id = ? ORDER BY seq`).all(sessionId, launch)
  return readRows(raw as (StoredMessage & { payload: string })[])
}
