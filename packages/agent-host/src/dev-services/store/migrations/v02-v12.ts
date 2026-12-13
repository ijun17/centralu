import { oneRow } from '../rows.js'
import { indexedText } from '../search-index.js'
import { MigrationRange, type MigrationStep } from './context.js'

export class StepsV2ToV12 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 2,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (!cols.some((c) => c.name === 'touched_paths')) {
            this.db.exec(`ALTER TABLE sessions ADD COLUMN touched_paths TEXT NOT NULL DEFAULT '[]'`)
          }
        },
      },
      {
        to: 3,
        breaksOlderReaders: false,
        heavy: true,
        run: () => {
          this.db.exec(`
            CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
              body, session_id UNINDEXED, seq UNINDEXED, tokenize='trigram'
            );
          `)
          const rows = this.db.prepare<unknown[], {
            session_id: string
            seq: number
            kind: string
            payload: string
          }>(`SELECT session_id, seq, kind, payload FROM messages`).all()
          const insert = this.db.prepare(`INSERT INTO messages_fts (body, session_id, seq) VALUES (?, ?, ?)`)
          const tx = this.db.transaction(() => {
            for (const r of rows) {
              const body = indexedText(r.kind, r.payload)
              if (body) insert.run(body, r.session_id, r.seq)
            }
          })
          tx()
        },
      },
      {
        to: 4,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (!cols.some((c) => c.name === 'model')) {
            this.db.exec(`ALTER TABLE sessions ADD COLUMN model TEXT`)
          }
          if (!cols.some((c) => c.name === 'permission_preset')) {
            this.db.exec(`ALTER TABLE sessions ADD COLUMN permission_preset TEXT NOT NULL DEFAULT 'normal'`)
          }
        },
      },
      {
        to: 5,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (!cols.some((c) => c.name === 'imported_from')) {
            this.db.exec(`ALTER TABLE sessions ADD COLUMN imported_from TEXT`)
          }
        },
      },
      {
        to: 6,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS command_cache (
              tool TEXT NOT NULL,
              cwd TEXT NOT NULL,
              commands TEXT NOT NULL,
              updated_at INTEGER NOT NULL,
              PRIMARY KEY (tool, cwd)
            )
          `)
        },
      },
      {
        to: 7,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (!cols.some((c) => c.name === 'effort')) {
            this.db.exec(`ALTER TABLE sessions ADD COLUMN effort TEXT`)
          }
        },
      },
      {
        to: 8,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (!cols.some((c) => c.name === 'sidebar_order')) {
            this.db.exec(`ALTER TABLE sessions ADD COLUMN sidebar_order INTEGER NOT NULL DEFAULT 0`)
          }
        },
      },
      {
        to: 9,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS grid_panels (
              session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
              position   INTEGER NOT NULL
            )
          `)
        },
      },
      {
        to: 10,
        breaksOlderReaders: false,
        ownTransaction: true,
        run: () => {
          const cols = this.db.prepare<unknown[], {
            name: string
            notnull: number
          }>(`PRAGMA table_info(sessions)`).all()
          const pid = cols.find((c) => c.name === 'project_id')
          if (!pid || pid.notnull === 0) return

          const before = oneRow(this.db.prepare<unknown[], { n: number }>(`SELECT COUNT(*) as n FROM sessions`).get()).n
          const names = cols.map((c) => c.name).join(', ')

          this.db.pragma('foreign_keys = OFF')
          try {
            this.db.transaction(() => this.rebuildSessionsTable(names, before))()
          } finally {
            this.db.pragma('foreign_keys = ON')
          }
        },
      },
      {
        to: 11,
        breaksOlderReaders: false,
        heavy: true,
        run: () => {
          const tx = this.db.transaction(() => {
            this.db.exec(`DROP TABLE IF EXISTS messages_fts`)
            this.db.exec(`
              CREATE VIRTUAL TABLE messages_fts USING fts5(
                body, session_id UNINDEXED, seq UNINDEXED, tokenize='trigram'
              );
            `)
            const rows = this.db.prepare<unknown[], {
              rowid: number
              session_id: string
              seq: number
              kind: string
              payload: string
            }>(`SELECT rowid, session_id, seq, kind, payload FROM messages`).all()
            const insert = this.db.prepare(
              `INSERT INTO messages_fts (rowid, body, session_id, seq) VALUES (?, ?, ?, ?)`,
            )
            for (const r of rows) {
              const body = indexedText(r.kind, r.payload)
              if (body) insert.run(r.rowid, body, r.session_id, r.seq)
            }
          })
          tx()
          this.vacuumAfterStep()
        },
      },
      {
        to: 12,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (!cols.some((c) => c.name === 'worktree_path')) {
            this.db.exec(`ALTER TABLE sessions ADD COLUMN worktree_path TEXT`)
            this.db.exec(`ALTER TABLE sessions ADD COLUMN worktree_branch TEXT`)
          }
        },
      },
    ]
  }

  private rebuildSessionsTable(names: string, before: number): void {
    this.db.exec(`
      CREATE TABLE sessions_new (
              id            TEXT PRIMARY KEY,
              project_id    TEXT REFERENCES projects(id) ON DELETE CASCADE,
              tool          TEXT NOT NULL,
              external_id   TEXT,
              name          TEXT NOT NULL,
              auto_named    INTEGER NOT NULL DEFAULT 1,
              state         TEXT NOT NULL DEFAULT 'idle',
              archived      INTEGER NOT NULL DEFAULT 0,
              is_orchestrator INTEGER NOT NULL DEFAULT 0,
              last_read_seq INTEGER NOT NULL DEFAULT 0,
              waiting_since INTEGER,
              created_at    INTEGER NOT NULL,
              touched_paths TEXT NOT NULL DEFAULT '[]',
              model         TEXT,
              effort        TEXT,
              verbosity     TEXT,
              permission_preset TEXT NOT NULL DEFAULT 'normal',
              imported_from TEXT,
              worktree_path TEXT,
              worktree_branch TEXT,
              sidebar_order INTEGER NOT NULL DEFAULT 0
            )
          `)
    this.db.exec(`INSERT INTO sessions_new (${names}) SELECT ${names} FROM sessions`)
    this.db.exec(`DROP TABLE sessions`)
    this.db.exec(`ALTER TABLE sessions_new RENAME TO sessions`)
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id, archived)`)

    const after = oneRow(this.db.prepare<unknown[], { n: number }>(`SELECT COUNT(*) as n FROM sessions`).get()).n
    if (after !== before) throw new Error(`Lost rows while migrating sessions: ${before} → ${after}`)
  }
}
