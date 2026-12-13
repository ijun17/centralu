import { MigrationRange, type MigrationStep } from './context.js'

export class StepsV58 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 58,
        breaksOlderReaders: false,
        run: () => {
          if (!this.hasTable('subagent_messages')) return
          const cols = new Set(this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(subagent_messages)`).all().map((c) => c.name))
          if (!cols.has('trashed_at')) this.db.exec(`ALTER TABLE subagent_messages ADD COLUMN trashed_at INTEGER`)
          this.db.exec(`CREATE INDEX IF NOT EXISTS subagent_messages_trash ON subagent_messages(session_id, trashed_at, parent_call_id)`)
        },
      },
      {
        to: 59,
        breaksOlderReaders: false,
        run: () => {
          const cols = new Set(this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(linked_machines)`).all().map((c) => c.name))
          if (cols.size > 0 && !cols.has('connect')) this.db.exec(`ALTER TABLE linked_machines ADD COLUMN connect TEXT`)
        },
      },
      {
        to: 60,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(linked_machines)`).all()
          if (cols.length > 0 && !cols.some((c) => c.name === 'asks')) {
            this.db.exec(`ALTER TABLE linked_machines ADD COLUMN asks INTEGER NOT NULL DEFAULT 0`)
          }
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS machine_ask_consents (
              machine_id   TEXT NOT NULL REFERENCES linked_machines(id) ON DELETE CASCADE,
              session_id   TEXT NOT NULL,
              session_name TEXT NOT NULL,
              project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
              decided_at   INTEGER NOT NULL,
              PRIMARY KEY (machine_id, session_id, project_id)
            )
          `)
        },
      },
      {
        to: 61,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS mail_threads (
              id          TEXT PRIMARY KEY,
              home        TEXT NOT NULL,
              project_id  TEXT,
              subject     TEXT NOT NULL,
              origin      TEXT NOT NULL,
              depth       INTEGER NOT NULL DEFAULT 0,
              parent_id   TEXT,
              follows     TEXT,
              state       TEXT NOT NULL,
              outcome     TEXT,
              owner       TEXT NOT NULL,
              assignee    TEXT,
              next_step   TEXT,
              links       TEXT NOT NULL DEFAULT '{}',
              rev         INTEGER NOT NULL DEFAULT 0,
              pinned_at   INTEGER,
              created_at  INTEGER NOT NULL,
              updated_at  INTEGER NOT NULL,
              state_since INTEGER NOT NULL,
              done_at     INTEGER
            );
            CREATE INDEX IF NOT EXISTS mail_threads_state ON mail_threads(state, updated_at);
            CREATE TABLE IF NOT EXISTS mail_participants (
              thread_id TEXT NOT NULL,
              address   TEXT NOT NULL,
              role      TEXT NOT NULL,
              joined_at INTEGER NOT NULL,
              left_at   INTEGER,
              read_seq  INTEGER NOT NULL DEFAULT 0,
              PRIMARY KEY (thread_id, address)
            );
            CREATE INDEX IF NOT EXISTS mail_participants_address ON mail_participants(address);
            CREATE TABLE IF NOT EXISTS mail_blockers (
              thread_id   TEXT NOT NULL,
              n           INTEGER NOT NULL,
              kind        TEXT NOT NULL,
              ref         TEXT,
              text        TEXT NOT NULL,
              resolved_at INTEGER,
              PRIMARY KEY (thread_id, n)
            );
            CREATE TABLE IF NOT EXISTS mail_messages (
              id          TEXT PRIMARY KEY,
              thread_id   TEXT NOT NULL,
              seq         INTEGER NOT NULL,
              home_seq    INTEGER,
              sender      TEXT NOT NULL,
              kind        TEXT NOT NULL,
              urgent      INTEGER NOT NULL DEFAULT 0,
              needs_owner INTEGER NOT NULL DEFAULT 0,
              wake        TEXT,
              reply_to    TEXT,
              body        TEXT NOT NULL,
              facts       TEXT NOT NULL DEFAULT '{}',
              dedupe_key  TEXT,
              created_at  INTEGER NOT NULL,
              UNIQUE (thread_id, seq),
              UNIQUE (thread_id, sender, dedupe_key)
            );
            CREATE INDEX IF NOT EXISTS mail_messages_dedupe ON mail_messages(sender, dedupe_key) WHERE dedupe_key IS NOT NULL;
            CREATE TABLE IF NOT EXISTS mail_receipts (
              message_id   TEXT NOT NULL,
              recipient    TEXT NOT NULL,
              due_at       INTEGER NOT NULL,
              attempt_at   INTEGER,
              delivered_at INTEGER,
              read_at      INTEGER,
              handled_at   INTEGER,
              held         TEXT,
              attempts     INTEGER NOT NULL DEFAULT 0,
              last_error   TEXT,
              PRIMARY KEY (message_id, recipient)
            );
            CREATE INDEX IF NOT EXISTS mail_receipts_pending ON mail_receipts(recipient, due_at) WHERE delivered_at IS NULL;
            CREATE TABLE IF NOT EXISTS mail_turns (
              session_id TEXT NOT NULL,
              turn_seq   INTEGER NOT NULL,
              thread_id  TEXT,
              started_by TEXT NOT NULL,
              started_at INTEGER NOT NULL,
              ended_at   INTEGER,
              outcome    TEXT,
              PRIMARY KEY (session_id, turn_seq)
            );
            CREATE INDEX IF NOT EXISTS mail_turns_open ON mail_turns(thread_id) WHERE ended_at IS NULL;
          `)
        },
      },
    ]
  }
}
