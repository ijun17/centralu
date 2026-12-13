import { MigrationRange, type MigrationStep } from './context.js'

export class StepsV41ToV47 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 41,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS subagent_messages (
              session_id     TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
              parent_call_id TEXT NOT NULL,
              seq            INTEGER NOT NULL,
              role           TEXT NOT NULL,
              kind           TEXT NOT NULL,
              payload        TEXT NOT NULL,
              ts             INTEGER NOT NULL,
              PRIMARY KEY (session_id, parent_call_id, seq)
            );
          `)
        },
      },
      {
        to: 42,
        breaksOlderReaders: false,
        run: () => {
          if (this.hasTable('grid_layout')) return
          this.db.transaction(() => {
            this.db.exec(`
              CREATE TABLE grid_layout (
                panel_key  TEXT PRIMARY KEY,
                kind       TEXT NOT NULL CHECK (kind IN ('session', 'app')),
                session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
                project_id TEXT,
                app_id     TEXT,
                position   INTEGER NOT NULL
              )
            `)
            if (!this.hasTable('grid_panels')) return
            this.db.exec(`
              INSERT OR IGNORE INTO grid_layout (panel_key, kind, session_id, position)
              SELECT 'session:' || session_id, 'session', session_id, position
                FROM grid_panels WHERE session_id IN (SELECT id FROM sessions)
            `)
          })()
        },
      },
      {
        to: 43,
        breaksOlderReaders: false,
        run: () => {
          const cols = new Set(
            this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(grid_layout)`).all().map((c) => c.name),
          )
          if (!cols.has('span_cols')) this.db.exec(`ALTER TABLE grid_layout ADD COLUMN span_cols INTEGER`)
          if (!cols.has('span_rows')) this.db.exec(`ALTER TABLE grid_layout ADD COLUMN span_rows INTEGER`)
        },
      },
      {
        to: 44,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS project_consents (
              from_project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
              to_project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
              kind            TEXT NOT NULL,
              decided_at      INTEGER NOT NULL,
              PRIMARY KEY (from_project_id, to_project_id, kind)
            )
          `)
        },
      },
      {
        to: 45,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (!cols.some((c) => c.name === 'asked_by_session_id')) this.db.exec(`ALTER TABLE sessions ADD COLUMN asked_by_session_id TEXT`)
        },
      },
      {
        to: 46,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS linked_machines (
              id                TEXT PRIMARY KEY,
              name              TEXT NOT NULL,
              ssh_target        TEXT NOT NULL,
              shell             TEXT NOT NULL DEFAULT 'posix',
              wsl_distro        TEXT,
              command           TEXT,
              slot              INTEGER NOT NULL UNIQUE,
              added_at          INTEGER NOT NULL,
              accepted_versions TEXT
            );
            CREATE TABLE IF NOT EXISTS machine_headers (
              machine_id TEXT NOT NULL REFERENCES linked_machines(id) ON DELETE CASCADE,
              kind       TEXT NOT NULL CHECK (kind IN ('session', 'project')),
              item_id    TEXT NOT NULL,
              info       TEXT NOT NULL,
              position   INTEGER NOT NULL DEFAULT 0,
              PRIMARY KEY (machine_id, kind, item_id)
            );
          `)
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(grid_layout)`).all()
          if (cols.length > 0 && !cols.some((c) => c.name === 'remote_session_id')) {
            this.db.exec(`ALTER TABLE grid_layout ADD COLUMN remote_session_id TEXT`)
          }
        },
      },
      {
        to: 47,
        breaksOlderReaders: false,
        run: () => {
          const cols = new Set(this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(grid_layout)`).all().map((c) => c.name))
          if (cols.size === 0) return
          if (!cols.has('remote_app_id')) this.db.exec(`ALTER TABLE grid_layout ADD COLUMN remote_app_id TEXT`)
          if (!cols.has('app_machine')) this.db.exec(`ALTER TABLE grid_layout ADD COLUMN app_machine TEXT`)
        },
      },
    ]
  }
}
