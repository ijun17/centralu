import { LEGACY_GRID_TABLE } from '@cc/protocol'
import { isObj } from '../../../kernel/json-value.js'
import { oneRow } from '../rows.js'
import { indexedText } from '../search-index.js'
import { APP_SETTINGS_DDL, MigrationRange, type MigrationStep } from './context.js'

export class StepsV13ToV27 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 13,
        breaksOlderReaders: true,
        run: () => {
          if (this.hasTable(LEGACY_GRID_TABLE)) {
            this.db.exec(
              `INSERT OR IGNORE INTO grid_panels (session_id, position)
               SELECT session_id, position FROM ${LEGACY_GRID_TABLE}`,
            )
            this.db.exec(`DROP TABLE ${LEGACY_GRID_TABLE}`)
          }
        },
      },
      {
        to: 14,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (!cols.some((c) => c.name === 'cwd')) {
            this.db.exec(`ALTER TABLE sessions ADD COLUMN cwd TEXT`)
          }
          this.db.exec(`
            UPDATE sessions
               SET cwd = COALESCE(worktree_path, (SELECT p.path FROM projects p WHERE p.id = sessions.project_id))
             WHERE cwd IS NULL
               AND (worktree_path IS NOT NULL OR project_id IS NOT NULL)
          `)
        },
      },
      {
        to: 15,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(projects)`).all()
          if (!cols.some((c) => c.name === 'commands')) {
            this.db.exec(`ALTER TABLE projects ADD COLUMN commands TEXT NOT NULL DEFAULT '[]'`)
          }
        },
      },
      {
        to: 16,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(APP_SETTINGS_DDL)
        },
      },
      {
        to: 17,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (!cols.some((c) => c.name === 'context_used')) {
            this.db.exec(`ALTER TABLE sessions ADD COLUMN context_used INTEGER`)
            this.db.exec(`ALTER TABLE sessions ADD COLUMN context_window INTEGER`)
            this.db.exec(`ALTER TABLE sessions ADD COLUMN context_exactness TEXT`)
          }
        },
      },
      {
        to: 18,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (!cols.some((c) => c.name === 'verbosity')) {
            this.db.exec(`ALTER TABLE sessions ADD COLUMN verbosity TEXT`)
          }
          if (!cols.some((c) => c.name === 'is_orchestrator')) {
            this.db.exec(`ALTER TABLE sessions ADD COLUMN is_orchestrator INTEGER NOT NULL DEFAULT 0`)
          }
        },
      },
      {
        to: 19,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`CREATE TABLE IF NOT EXISTS commit_sessions (
            project_id TEXT NOT NULL,
            sha        TEXT NOT NULL,
            session_id TEXT NOT NULL,
            ts         INTEGER NOT NULL,
            PRIMARY KEY (project_id, sha)
          )`)
        },
      },
      {
        to: 20,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (!cols.some((c) => c.name === 'service_tier')) {
            this.db.exec(`ALTER TABLE sessions ADD COLUMN service_tier TEXT`)
          }
        },
      },
      {
        to: 21,
        breaksOlderReaders: false,
        heavy: true,
        run: () => this.mergeDeltaRows(),
      },
      {
        to: 22,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (!cols.some((c) => c.name === 'parent_session_id')) {
            this.db.exec(`ALTER TABLE sessions ADD COLUMN parent_session_id TEXT`)
          }
        },
      },
      {
        to: 23,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(projects)`).all()
          if (!cols.some((c) => c.name === 'worktree_setup')) {
            this.db.exec(`ALTER TABLE projects ADD COLUMN worktree_setup TEXT`)
          }
        },
      },
      {
        to: 24,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all()
          if (!cols.some((c) => c.name === 'worktree_base')) {
            this.db.exec(`ALTER TABLE sessions ADD COLUMN worktree_base TEXT`)
          }
        },
      },
      {
        to: 25,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(projects)`).all()
          if (!cols.some((c) => c.name === 'default_effort')) {
            this.db.exec(`ALTER TABLE projects ADD COLUMN default_effort TEXT`)
          }
        },
      },
      {
        to: 26,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(
            `UPDATE sessions SET is_orchestrator = 0 WHERE is_orchestrator = 1 AND project_id IS NOT NULL`,
          )
        },
      },
      {
        to: 27,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(projects)`).all()
          if (!cols.some((c) => c.name === 'worktree_manager')) {
            this.db.exec(`ALTER TABLE projects ADD COLUMN worktree_manager TEXT`)
          }
        },
      },
    ]
  }

  private mergeDeltaRows(): void {
    const before = oneRow(this.db.prepare<unknown[], { n: number }>(`SELECT COUNT(*) as n FROM messages`).get())
    const tx = this.db.transaction(() => {
      const rows = this.db
        .prepare<unknown[], {
        rowid: number
        session_id: string
        seq: number
        role: string
        kind: string
        payload: string
        ts: number
      }>(`SELECT rowid, session_id, seq, role, kind, payload, ts FROM messages ORDER BY session_id, seq`)
        .all()

      const update = this.db.prepare(`UPDATE messages SET payload = ?, ts = ? WHERE rowid = ?`)
      const del = this.db.prepare(`DELETE FROM messages WHERE rowid = ?`)

      let head: {
        rowid: number
        sessionId: string
        kind: string
        payload: Record<string, unknown>
        text: string
        merged: boolean
      } | null = null
      let lastTs = 0
      const closeRun = () => {
        if (!head) return
        if (head.merged) update.run(JSON.stringify({ ...head.payload, text: head.text }), lastTs, head.rowid)
        head = null
      }

      for (const r of rows) {
        const streaming = r.role === 'assistant' && (r.kind === 'text' || r.kind === 'reasoning')
        if (!streaming) {
          closeRun()
          continue
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(r.payload)
        } catch {
          closeRun()
          continue
        }
        if (!isObj(parsed)) {
          closeRun()
          continue
        }
        const payload = parsed
        const text = typeof payload.text === 'string' ? payload.text : ''
        if (head && head.sessionId === r.session_id && head.kind === r.kind) {
          head.text += text
          head.merged = true
          lastTs = r.ts
          del.run(r.rowid)
        } else {
          closeRun()
          head = { rowid: r.rowid, sessionId: r.session_id, kind: r.kind, payload, text, merged: false }
          lastTs = r.ts
        }
      }
      closeRun()

      this.db.exec(`DROP TABLE IF EXISTS messages_fts`)
      this.db.exec(`
        CREATE VIRTUAL TABLE messages_fts USING fts5(
          body, session_id UNINDEXED, seq UNINDEXED, tokenize='trigram'
        );
      `)
      const fresh = this.db.prepare<unknown[], {
        rowid: number
        session_id: string
        seq: number
        kind: string
        payload: string
      }>(`SELECT rowid, session_id, seq, kind, payload FROM messages`).all()
      const insert = this.db.prepare(
        `INSERT INTO messages_fts (rowid, body, session_id, seq) VALUES (?, ?, ?, ?)`,
      )
      for (const r of fresh) {
        const body = indexedText(r.kind, r.payload)
        if (body) insert.run(r.rowid, body, r.session_id, r.seq)
      }
    })
    tx()
    const after = oneRow(this.db.prepare<unknown[], { n: number }>(`SELECT COUNT(*) as n FROM messages`).get())
    if (after.n < before.n) {
      console.error(`[store] merged streaming rows into messages: ${before.n} -> ${after.n} rows`)
      this.vacuumAfterStep()
    }
  }
}
