import type Database from 'better-sqlite3'

export const APP_SETTINGS_DDL = `
  CREATE TABLE IF NOT EXISTS app_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`

export const HUB_SELF_KEY = 'hub.selfId'

export function tableExists(db: Database.Database, name: string): boolean {
  return db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) !== undefined
}

export function readStoreKey(db: Database.Database, key: string): string | null {
  if (!tableExists(db, 'app_settings')) return null
  const row = db.prepare<unknown[], { value: string }>(`SELECT value FROM app_settings WHERE key = ?`).get(key)
  return row?.value ?? null
}

export function writeStoreKey(db: Database.Database, key: string, value: string | null): void {
  db.exec(APP_SETTINGS_DDL)
  if (value === null) db.prepare(`DELETE FROM app_settings WHERE key = ?`).run(key)
  else db.prepare(`INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value)
}
