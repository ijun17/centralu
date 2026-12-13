import { MigrationRange, type MigrationStep } from './context.js'

export class StepsV62 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 62,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS usage_readings (
              tool       TEXT NOT NULL,
              account    TEXT NOT NULL,
              window_id  TEXT NOT NULL,
              scope      TEXT NOT NULL DEFAULT '',
              label      TEXT NOT NULL DEFAULT '',
              at         INTEGER NOT NULL,
              percent    REAL NOT NULL,
              resets_at  INTEGER,
              PRIMARY KEY (tool, account, window_id, scope, at)
            );
            CREATE INDEX IF NOT EXISTS idx_usage_readings_at ON usage_readings(at);
            CREATE TABLE IF NOT EXISTS usage_buckets (
              hour           INTEGER NOT NULL,
              session_id     TEXT NOT NULL,
              project_id     TEXT NOT NULL DEFAULT '',
              tool           TEXT NOT NULL,
              model          TEXT NOT NULL DEFAULT '',
              machine        TEXT NOT NULL DEFAULT '',
              requests       INTEGER NOT NULL DEFAULT 0,
              input          INTEGER NOT NULL DEFAULT 0,
              cache_read     INTEGER NOT NULL DEFAULT 0,
              cache_write    INTEGER NOT NULL DEFAULT 0,
              cache_write_5m INTEGER NOT NULL DEFAULT 0,
              cache_write_1h INTEGER NOT NULL DEFAULT 0,
              output         INTEGER NOT NULL DEFAULT 0,
              rebuilds       INTEGER NOT NULL DEFAULT 0,
              causes         TEXT NOT NULL DEFAULT '{}',
              PRIMARY KEY (hour, session_id, project_id, tool, model, machine)
            );
            CREATE INDEX IF NOT EXISTS idx_usage_buckets_session ON usage_buckets(session_id);
          `)
        },
      },
      {
        to: 63,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(usage_buckets)`).all()
          if (cols.length > 0 && !cols.some((c) => c.name === 'rebuild_tokens')) {
            this.db.exec(`ALTER TABLE usage_buckets ADD COLUMN rebuild_tokens INTEGER NOT NULL DEFAULT 0`)
          }
        },
      },
      {
        to: 64,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS usage_local_totals (
              tool   TEXT PRIMARY KEY,
              at     INTEGER NOT NULL,
              totals TEXT NOT NULL
            );
          `)
        },
      },
    ]
  }
}
