import type Database from 'better-sqlite3'
import { vi } from 'vitest'
import type { StoredMessage } from '@cc/protocol'
import type { Store } from './store.js'
import { readRows } from './store/messages.js'
import { unpackOutput } from './store/tool-output.js'

const dbOf = (store: Store) => (store as unknown as { db: Database.Database }).db

type Planned = { sql: string; plan: string[] }

export function recordReads(store: Store): { reads: Planned[]; stop(): void } {
  const db = dbOf(store)
  const prepare = db.prepare.bind(db)
  const reads: Planned[] = []
  const spy = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
    const stmt = prepare(sql)
    if (!/^\s*(\/\*.*?\*\/\s*)?(SELECT|WITH)\b/is.test(sql)) return stmt
    return new Proxy(stmt, {
      get(target, key) {
        if (key === 'all' || key === 'get') {
          return (...args: unknown[]) => {
            reads.push({ sql, plan: prepare<unknown[], { detail: string }>(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((p) => p.detail) })
            return key === 'all' ? target.all(...args) : target.get(...args)
          }
        }
        const v: unknown = Reflect.get(target, key)
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
      },
    })
  })
  return { reads, stop: () => spy.mockRestore() }
}

export function plansOf(store: Store, read: () => unknown): string[] {
  const { reads, stop } = recordReads(store)
  try {
    read()
  } finally {
    stop()
  }
  return reads.flatMap((r) => r.plan)
}

const readsMessages = (r: Planned) => /\b(FROM|JOIN)\s+messages\b/i.test(r.sql)

export function messageReads(reads: readonly Planned[]): { all: number; overEverySession: string[] } {
  const all = reads.filter(readsMessages)
  return { all: all.length, overEverySession: all.filter((r) => r.plan.some((d) => /^SCAN (?!\S+ VIRTUAL TABLE)/.test(d))).map((r) => `${r.sql.replace(/\s+/g, ' ')}: ${r.plan.join(' | ')}`) }
}

export function storedRows(store: Store, sessionId: string, launch?: string): StoredMessage[] {
  const db = dbOf(store)
  const raw = launch === undefined
    ? db.prepare(`SELECT session_id as sessionId, seq, role, kind, payload, ts, output FROM messages WHERE session_id = ? ORDER BY seq`).all(sessionId)
    : db.prepare(`SELECT session_id as sessionId, seq, role, kind, payload, ts, output FROM subagent_messages WHERE session_id = ? AND parent_call_id = ? ORDER BY seq`).all(sessionId, launch)
  return readRows(raw as (StoredMessage & { payload: string })[]).map((r) => {
    const { output, payload, ...row } = r as StoredMessage & { output: Buffer | null; payload: { summary: string } }
    return { ...row, payload: output === null || 'output' in payload ? payload : { ...payload, output: unpackOutput(payload.summary, output) } }
  })
}

export const storedSession = (store: Store, sessionId: string): unknown => dbOf(store).prepare(`SELECT * FROM sessions WHERE id = ?`).get(sessionId)
