import { oneRow, pragmaNumber } from '../rows.js'
import { INDEXED_KINDS, indexedText } from '../search-index.js'
import { bytesText } from '../../../kernel/bytes-text.js'
import { VACUUM_FREE_BYTES } from '../vacuum.js'
import { MigrationRange, type MigrationStep } from './context.js'

export class StepsV28ToV40 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 28,
        breaksOlderReaders: true,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (!cols.some((c) => c.name === 'archived')) return
          this.db.exec(`DROP INDEX IF EXISTS idx_sessions_project`)
          this.db.exec(`ALTER TABLE sessions DROP COLUMN archived`)
          this.db.exec(`CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id)`)
        },
      },
      {
        to: 29,
        breaksOlderReaders: false,
        run: () => {
          const rows = this.db
            .prepare<unknown[], { rowid: number; session_id: string; ts: number }>(`SELECT rowid, session_id, ts FROM messages ORDER BY session_id, seq DESC`)
            .all()
          const fix = this.db.prepare(`UPDATE messages SET ts = ? WHERE rowid = ?`)
          let repaired = 0
          const tx = this.db.transaction(() => {
            let session = ''
            let floor = Number.MAX_SAFE_INTEGER
            for (const r of rows) {
              if (r.session_id !== session) {
                session = r.session_id
                floor = Number.MAX_SAFE_INTEGER
              }
              if (r.ts > floor) {
                fix.run(floor, r.rowid)
                repaired += 1
              } else {
                floor = r.ts
              }
            }
          })
          tx()
          if (repaired > 0) console.error(`[store] repaired ${repaired} message timestamps trampled by the merge migration`)
        },
      },
      {
        to: 30,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (!cols.some((c) => c.name === 'scope_session_ids')) {
            this.db.exec(`ALTER TABLE sessions ADD COLUMN scope_session_ids TEXT`)
          }
          if (!cols.some((c) => c.name === 'role_append')) {
            this.db.exec(`ALTER TABLE sessions ADD COLUMN role_append TEXT`)
          }
        },
      },
      {
        to: 31,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (!cols.some((c) => c.name === 'app_id')) {
            this.db.exec(`ALTER TABLE sessions ADD COLUMN app_id TEXT`)
          }
        },
      },
      {
        to: 32,
        breaksOlderReaders: true,
        run: () => {
          const cols = () => this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(projects)`).all()
          if (!cols().some((c) => c.name === 'default_models')) {
            this.db.exec(`ALTER TABLE projects ADD COLUMN default_models TEXT`)
          }
          for (const dead of ['default_model', 'default_effort']) {
            if (cols().some((c) => c.name === dead)) {
              this.db.exec(`ALTER TABLE projects DROP COLUMN ${dead}`)
            }
          }
        },
      },
      {
        to: 33,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(projects)`).all()
          if (!cols.some((c) => c.name === 'trusted')) {
            this.db.exec(`ALTER TABLE projects ADD COLUMN trusted INTEGER NOT NULL DEFAULT 0`)
          }
        },
      },
      {
        to: 34,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS app_runs (
              id                TEXT PRIMARY KEY,
              project_id        TEXT,
              app_id            TEXT NOT NULL,
              tool              TEXT NOT NULL,
              caller_kind       TEXT NOT NULL,
              caller_session_id TEXT,
              parent_run_id     TEXT,
              status            TEXT NOT NULL,
              duration_ms       INTEGER,
              args_digest       TEXT NOT NULL,
              args_summary      TEXT NOT NULL,
              error             TEXT,
              created_at        INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_app_runs_app ON app_runs(app_id, project_id, created_at);
            CREATE TABLE IF NOT EXISTS app_run_failures (
              run_id     TEXT PRIMARY KEY,
              project_id TEXT,
              app_id     TEXT NOT NULL,
              args       TEXT NOT NULL,
              result     TEXT,
              created_at INTEGER NOT NULL
            );
          `)
        },
      },
      {
        to: 35,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`UPDATE projects SET trusted = 1`)
        },
      },
      {
        to: 36,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS app_permissions (
              app_key    TEXT NOT NULL,
              project_id TEXT,
              capability TEXT NOT NULL,
              text       TEXT NOT NULL,
              decision   TEXT NOT NULL,
              uses_stamp TEXT NOT NULL,
              decided_at INTEGER NOT NULL,
              PRIMARY KEY (app_key, capability)
            );
          `)
        },
      },
      {
        to: 37,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(app_runs)`).all()
          if (cols.length === 0) return
          if (!cols.some((c) => c.name === 'kind')) this.db.exec(`ALTER TABLE app_runs ADD COLUMN kind TEXT NOT NULL DEFAULT 'tool'`)
          if (!cols.some((c) => c.name === 'session_id')) this.db.exec(`ALTER TABLE app_runs ADD COLUMN session_id TEXT`)
          this.db.exec(`CREATE INDEX IF NOT EXISTS idx_app_runs_parent ON app_runs(parent_run_id)`)
        },
      },
      {
        to: 38,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(app_runs)`).all()
          if (cols.length === 0) return
          if (!cols.some((c) => c.name === 'tokens_in')) this.db.exec(`ALTER TABLE app_runs ADD COLUMN tokens_in INTEGER`)
          if (!cols.some((c) => c.name === 'tokens_out')) this.db.exec(`ALTER TABLE app_runs ADD COLUMN tokens_out INTEGER`)
        },
      },
      {
        to: 39,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (!cols.some((c) => c.name === 'deleted_at')) this.db.exec(`ALTER TABLE sessions ADD COLUMN deleted_at INTEGER`)
          if (!cols.some((c) => c.name === 'trash')) this.db.exec(`ALTER TABLE sessions ADD COLUMN trash TEXT`)
        },
      },
      {
        to: 40,
        breaksOlderReaders: false,
        heavy: true,
        run: () => this.rebuildIndexWithoutToolCalls(),
      },
    ]
  }

  private rebuildIndexWithoutToolCalls(): void {
    const kinds = `(${[...INDEXED_KINDS].map((k) => `'${k}'`).join(', ')})`
    const present = this.hasTable('messages_fts')
    const stale = present
      ? oneRow(
          this.db
            .prepare<unknown[], { n: number }>(
              `SELECT COUNT(*) as n FROM messages_fts f
             WHERE NOT EXISTS (SELECT 1 FROM messages m WHERE m.rowid = f.rowid AND m.kind IN ${kinds})`,
            )
            .get(),
        )
      : { n: 0 }
    const t0 = Date.now()
    let rows = 0
    if (stale.n > 0 || !present) {
      this.db.transaction(() => {
        this.db.exec(`DROP TABLE IF EXISTS messages_fts`)
        this.db.exec(`
          CREATE VIRTUAL TABLE messages_fts USING fts5(
            body, session_id UNINDEXED, seq UNINDEXED, tokenize='trigram'
          );
        `)
        const insert = this.db.prepare(`INSERT INTO messages_fts (rowid, body, session_id, seq) VALUES (?, ?, ?, ?)`)
        const pick = this.db.prepare<unknown[], { rowid: number; session_id: string; seq: number; kind: string; payload: string }>(
          `SELECT rowid, session_id, seq, kind, payload FROM messages
           WHERE kind IN ${kinds} AND session_id NOT IN (SELECT id FROM sessions WHERE deleted_at IS NOT NULL)`,
        )
        for (const r of pick.all()) {
          const body = indexedText(r.kind, r.payload)
          if (!body) continue
          insert.run(r.rowid, body, r.session_id, r.seq)
          rows += 1
        }
      })()
    }
    const t1 = Date.now()
    const pageSize = pragmaNumber(this.db, 'page_size')
    const free = pragmaNumber(this.db, 'freelist_count') * pageSize
    if (free < VACUUM_FREE_BYTES) {
      if (stale.n > 0) console.error(`[store] search index rebuilt without tool calls: dropped ${stale.n} rows, kept ${rows} (${t1 - t0}ms)`)
      return
    }
    this.vacuumAfterStep(({ before, after, ms }) =>
      console.error(
        `[store] search index rebuilt without tool calls: dropped ${stale.n} rows, kept ${rows} (${t1 - t0}ms); ` +
          `vacuumed ${bytesText(before)} -> ${bytesText(after)} (${ms}ms)`,
      ),
    )
  }
}
