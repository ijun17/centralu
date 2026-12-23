import { APP_SETTINGS_DDL, MigrationRange, type MigrationStep } from './context.js'

const MINIAPP_TABLES = `
  CREATE TABLE IF NOT EXISTS miniapp_runs (
    id                TEXT PRIMARY KEY,
    project_id        TEXT,
    miniapp_id        TEXT NOT NULL,
    kind              TEXT NOT NULL DEFAULT 'tool',
    tool              TEXT NOT NULL,
    caller_kind       TEXT NOT NULL,
    caller_session_id TEXT,
    session_id        TEXT,
    parent_run_id     TEXT,
    status            TEXT NOT NULL,
    duration_ms       INTEGER,
    tokens_in         INTEGER,
    tokens_out        INTEGER,
    args_digest       TEXT NOT NULL,
    args_summary      TEXT NOT NULL,
    request           TEXT,
    answer            TEXT,
    output            TEXT,
    error             TEXT,
    created_at        INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_miniapp_runs_miniapp ON miniapp_runs(miniapp_id, project_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_miniapp_runs_parent ON miniapp_runs(parent_run_id);
  CREATE TABLE IF NOT EXISTS miniapp_run_failures (
    run_id     TEXT PRIMARY KEY,
    project_id TEXT,
    miniapp_id TEXT NOT NULL,
    args       TEXT NOT NULL,
    result     TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS miniapp_run_records (
    run_id       TEXT PRIMARY KEY,
    project_id   TEXT,
    project_name TEXT,
    miniapp_id   TEXT NOT NULL,
    miniapp_name TEXT NOT NULL,
    session_id   TEXT NOT NULL,
    session_name TEXT NOT NULL,
    tool         TEXT NOT NULL,
    status       TEXT NOT NULL,
    duration_ms  INTEGER,
    tokens_in    INTEGER,
    tokens_out   INTEGER,
    request      TEXT NOT NULL,
    answer       TEXT NOT NULL,
    output       TEXT,
    started_at   INTEGER NOT NULL,
    kept_at      INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_miniapp_run_records_miniapp ON miniapp_run_records(miniapp_id, project_id, started_at);
  CREATE TABLE IF NOT EXISTS miniapp_run_messages (
    run_id  TEXT NOT NULL,
    seq     INTEGER NOT NULL,
    role    TEXT NOT NULL,
    kind    TEXT NOT NULL,
    payload TEXT NOT NULL,
    ts      INTEGER NOT NULL,
    PRIMARY KEY (run_id, seq)
  );
  CREATE TABLE IF NOT EXISTS miniapp_run_subagent_messages (
    run_id         TEXT NOT NULL,
    parent_call_id TEXT NOT NULL,
    seq            INTEGER NOT NULL,
    role           TEXT NOT NULL,
    kind           TEXT NOT NULL,
    payload        TEXT NOT NULL,
    ts             INTEGER NOT NULL,
    PRIMARY KEY (run_id, parent_call_id, seq)
  );
`

export const MIRRORED_TABLES = ['runs', 'run_failures', 'run_records', 'run_messages', 'run_subagent_messages'] as const

export const MIRRORED_COLUMNS = [
  ['sessions', ['miniapp_id']],
  ['grid_layout', ['miniapp_id', 'remote_miniapp_id', 'miniapp_machine']],
] as const

export const MIRRORED_SETTING_KEYS = [
  ['apps.viewPorts', 'miniapps.viewPorts'],
  ['app_off:', 'miniapp_off:'],
  ['session_apps:', 'session_miniapps:'],
  ['session_app_names:', 'session_miniapp_names:'],
] as const

export const oldColumn = (column: string): string => column.replace('miniapp_', 'app_')

export const followedColumns = (table: string, to: readonly string[], from: readonly string[]): string =>
  `UPDATE ${table} SET ${to.map((c, i) => `${c} = NEW.${from[i]}`).join(', ')} WHERE rowid = NEW.rowid;`

export const mirroredKey = (pairs: readonly (readonly [string, string])[], key: string): string =>
  `CASE ${pairs.map(([from, to]) => `WHEN substr(${key}, 1, ${from.length}) = '${from}' THEN '${to}' || substr(${key}, ${from.length + 1})`).join(' ')} END`

export class StepsV86 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 86,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(MINIAPP_TABLES)
          for (const name of MIRRORED_TABLES) this.followTable(`app_${name}`, `miniapp_${name}`)
          for (const [table, columns] of MIRRORED_COLUMNS) this.followColumns(table, columns)
          this.followSettings()
        },
      },
    ]
  }

  private followTable(from: string, to: string): void {
    if (!this.hasTable(from)) return
    const columns = this.db.prepare<unknown[], { name: string; pk: number }>(`PRAGMA table_info(${to})`).all()
    const names = columns.map((c) => c.name)
    const list = names.join(', ')
    const same = columns.filter((c) => c.pk > 0).map((c) => `${c.name} = OLD.${c.name}`).join(' AND ')
    this.db.exec(`
      INSERT OR REPLACE INTO ${to} (${list}) SELECT ${names.map(oldColumn).join(', ')} FROM ${from} ORDER BY rowid;
      CREATE TRIGGER IF NOT EXISTS ${to}_added AFTER INSERT ON ${from} BEGIN
        INSERT INTO ${to} (${list}) VALUES (${names.map((n) => `NEW.${oldColumn(n)}`).join(', ')});
      END;
      CREATE TRIGGER IF NOT EXISTS ${to}_changed AFTER UPDATE ON ${from} BEGIN
        UPDATE ${to} SET ${names.map((n) => `${n} = NEW.${oldColumn(n)}`).join(', ')} WHERE ${same};
      END;
      CREATE TRIGGER IF NOT EXISTS ${to}_removed AFTER DELETE ON ${from} BEGIN
        DELETE FROM ${to} WHERE ${same};
      END;
    `)
  }

  private followColumns(table: string, columns: readonly string[]): void {
    const held = new Set(this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(${table})`).all().map((c) => c.name))
    if (!columns.map(oldColumn).every((c) => held.has(c))) return
    for (const c of columns) this.addColumn(table, c, 'TEXT')
    const old = columns.map(oldColumn)
    const taken = old.map((c) => `NEW.${c} IS NOT NULL`).join(' OR ')
    const differs = columns.map((c) => `NEW.${c} IS NOT NEW.${oldColumn(c)}`).join(' OR ')
    const follow = followedColumns(table, columns, old)
    this.db.exec(`
      UPDATE ${table} SET ${columns.map((c) => `${c} = ${oldColumn(c)}`).join(', ')} WHERE ${old.map((c) => `${c} IS NOT NULL`).join(' OR ')};
      CREATE TRIGGER IF NOT EXISTS ${table}_miniapp_added AFTER INSERT ON ${table} WHEN ${taken} BEGIN ${follow} END;
      CREATE TRIGGER IF NOT EXISTS ${table}_miniapp_changed AFTER UPDATE OF ${old.join(', ')} ON ${table} WHEN ${differs} BEGIN ${follow} END;
    `)
  }

  private followSettings(): void {
    const named = (key: string) => mirroredKey(MIRRORED_SETTING_KEYS, key)
    const follow = `DELETE FROM app_settings WHERE key = ${named('NEW.key')}; INSERT INTO app_settings (key, value) VALUES (${named('NEW.key')}, NEW.value);`
    this.db.exec(`
      ${APP_SETTINGS_DDL}
      INSERT OR REPLACE INTO app_settings (key, value) SELECT ${named('key')}, value FROM app_settings WHERE ${named('key')} IS NOT NULL;
      CREATE TRIGGER IF NOT EXISTS app_settings_miniapp_added AFTER INSERT ON app_settings WHEN ${named('NEW.key')} IS NOT NULL BEGIN ${follow} END;
      CREATE TRIGGER IF NOT EXISTS app_settings_miniapp_changed AFTER UPDATE ON app_settings WHEN ${named('NEW.key')} IS NOT NULL BEGIN ${follow} END;
      CREATE TRIGGER IF NOT EXISTS app_settings_miniapp_removed AFTER DELETE ON app_settings WHEN ${named('OLD.key')} IS NOT NULL BEGIN
        DELETE FROM app_settings WHERE key = ${named('OLD.key')};
      END;
    `)
  }
}
