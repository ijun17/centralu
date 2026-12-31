import { MigrationRange, type MigrationStep } from './context.js'

export const OLDEST_STORE = 27

export class StepV27 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: OLDEST_STORE,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            ALTER TABLE sessions ADD COLUMN touched_paths TEXT NOT NULL DEFAULT '[]';
            ALTER TABLE sessions ADD COLUMN model TEXT;
            ALTER TABLE sessions ADD COLUMN permission_preset TEXT NOT NULL DEFAULT 'normal';
            ALTER TABLE sessions ADD COLUMN imported_from TEXT;
            ALTER TABLE sessions ADD COLUMN effort TEXT;
            ALTER TABLE sessions ADD COLUMN sidebar_order INTEGER NOT NULL DEFAULT 0;
            ALTER TABLE sessions ADD COLUMN worktree_path TEXT;
            ALTER TABLE sessions ADD COLUMN worktree_branch TEXT;
            ALTER TABLE sessions ADD COLUMN cwd TEXT;
            ALTER TABLE sessions ADD COLUMN context_used INTEGER;
            ALTER TABLE sessions ADD COLUMN context_window INTEGER;
            ALTER TABLE sessions ADD COLUMN context_exactness TEXT;
            ALTER TABLE sessions ADD COLUMN verbosity TEXT;
            ALTER TABLE sessions ADD COLUMN service_tier TEXT;
            ALTER TABLE sessions ADD COLUMN parent_session_id TEXT;
            ALTER TABLE sessions ADD COLUMN worktree_base TEXT;
            ALTER TABLE projects ADD COLUMN commands TEXT NOT NULL DEFAULT '[]';
            ALTER TABLE projects ADD COLUMN worktree_setup TEXT;
            ALTER TABLE projects ADD COLUMN default_effort TEXT;
            ALTER TABLE projects ADD COLUMN worktree_manager TEXT;
            CREATE TABLE command_cache (
              tool TEXT NOT NULL,
              cwd TEXT NOT NULL,
              commands TEXT NOT NULL,
              updated_at INTEGER NOT NULL,
              PRIMARY KEY (tool, cwd)
            );
            CREATE TABLE grid_panels (
              session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
              position   INTEGER NOT NULL
            )
          `)
          this.db.exec(`
        CREATE VIRTUAL TABLE messages_fts USING fts5(
          body, session_id UNINDEXED, seq UNINDEXED, tokenize='trigram'
        );
      `)
          this.vacuumAfterStep()
        },
      },
    ]
  }
}
