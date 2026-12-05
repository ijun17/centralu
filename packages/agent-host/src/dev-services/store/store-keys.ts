import type Database from 'better-sqlite3'

/** The host's own settings (v16). Also created by the first write of `min_reader_version`, which can come before v16 */
export const APP_SETTINGS_DDL = `
  CREATE TABLE IF NOT EXISTS app_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`

/**
 * This computer's id as a hub (#550), made once and kept: the host id in every mail id and address (#1347, mailbox §4, §5.2).
 * Written by `hubSelfId` (links/stored.ts); the store's purge reads it to find this host's own mail rows
 */
export const HUB_SELF_KEY = 'hub.selfId'

/** Whether the store has the table: a store step or a read before the step that made it finds none */
export function tableExists(db: Database.Database, name: string): boolean {
  return db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) !== undefined
}

/**
 * A key the store's own bookkeeping keeps in `app_settings`: the reader floor (reader-gate.ts), the steps a swap left
 * for later (migrate-runner.ts) and an owed vacuum (vacuum.ts). Read before schema.sql and the migrations have run, so
 * a store from before v16 has no table yet, which reads as null, as a missing row does.
 */
export function readStoreKey(db: Database.Database, key: string): string | null {
  if (!tableExists(db, 'app_settings')) return null
  const row = db.prepare<unknown[], { value: string }>(`SELECT value FROM app_settings WHERE key = ?`).get(key)
  return row?.value ?? null
}

/**
 * Writes one of them, or deletes it for `null`. The table is made first: v13 raises the reader floor before v16 has
 * made it, and the DDL is the same, so v16 then finds it in place.
 */
export function writeStoreKey(db: Database.Database, key: string, value: string | null): void {
  db.exec(APP_SETTINGS_DDL)
  if (value === null) db.prepare(`DELETE FROM app_settings WHERE key = ?`).run(key)
  else db.prepare(`INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value)
}
