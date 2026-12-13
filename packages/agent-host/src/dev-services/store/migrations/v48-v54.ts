import { MigrationRange, type MigrationStep } from './context.js'

export class StepsV48ToV54 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 48,
        breaksOlderReaders: false,
        run: () => {
          const cols = new Set(this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all().map((c) => c.name))
          if (!['asked_by_session_id', 'parent_session_id', 'worktree_path'].every((c) => cols.has(c))) return
          this.db.exec(`
            UPDATE sessions SET asked_by_session_id = parent_session_id
             WHERE asked_by_session_id IS NULL AND parent_session_id IS NOT NULL AND worktree_path IS NOT NULL
          `)
        },
      },
      {
        to: 49,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS report_marks (
              session_id        TEXT PRIMARY KEY,
              caller_session_id TEXT NOT NULL,
              marked_at         INTEGER NOT NULL
            )
          `)
        },
      },
      {
        to: 50,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS agent_start_requests (
              request_id        TEXT PRIMARY KEY,
              caller_session_id TEXT NOT NULL,
              request           TEXT NOT NULL,
              asked_at          INTEGER NOT NULL
            )
          `)
        },
      },
      {
        to: 51,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS delegated_turns (
              session_id        TEXT PRIMARY KEY,
              caller_session_id TEXT NOT NULL,
              started_at        INTEGER NOT NULL,
              told_cards        TEXT NOT NULL DEFAULT '',
              turn_id           TEXT NOT NULL DEFAULT ''
            )
          `)
        },
      },
      {
        to: 52,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS queued_requests (
              id                TEXT PRIMARY KEY,
              session_id        TEXT NOT NULL,
              caller_session_id TEXT NOT NULL,
              via               TEXT NOT NULL,
              text              TEXT NOT NULL,
              queued_at         INTEGER NOT NULL,
              delivering_at     INTEGER
            )
          `)
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all().map((c) => c.name)
          if (!cols.includes('forked_from_session_id')) this.db.exec(`ALTER TABLE sessions ADD COLUMN forked_from_session_id TEXT`)
        },
      },
      {
        to: 53,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all().map((c) => c.name)
          if (!cols.includes('interruption')) this.db.exec(`ALTER TABLE sessions ADD COLUMN interruption TEXT`)
        },
      },
      {
        to: 54,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(queued_requests)`).all().map((c) => c.name)
          if (!cols.includes('opened_by_auto')) this.db.exec(`ALTER TABLE queued_requests ADD COLUMN opened_by_auto INTEGER`)
        },
      },
    ]
  }
}
