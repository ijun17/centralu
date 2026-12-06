import { rewriteOldMailWords } from '../old-mail-words.js'
import { MigrationRange, type MigrationStep } from './context.js'

/** The migration steps from v80 on. The rule they follow is written above `migrationSteps` in `index.ts` */
export class StepsV80 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 80,
        breaksOlderReaders: false,
        /**
         * Two roles (#2633, docs/agent-host/tool-profiles.md "Roles"): the Assistant and every other session. The row facts the old tool
         * profiles were read from go: `scope_session_ids` (a coordinator's members, its `scoped` profile) and `role_append` (a coordinator's
         * or an app builder's role text), set to null on every row that has them. Which app a builder builds stays in the app's builder slot,
         * and its text is the top of `app guide`. A helper's and a worker's profile were read from `asked_by_session_id` and the project,
         * which keep their meaning, so nothing of theirs changes.
         *
         * **Not breaking.** The columns stay; every build the floor (75) admits writes them by name and reads null in both. Such a build, after
         * a rollback, reads a former coordinator as a session with no members (`worker`), and a builder's role from its app at every start,
         * reading `role_append` only when the app cannot be read. The columns are dropped by a later contract step (#2656).
         */
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all().map((c) => c.name)
          if (cols.includes('scope_session_ids')) this.db.exec(`UPDATE sessions SET scope_session_ids = NULL WHERE scope_session_ids IS NOT NULL`)
          if (cols.includes('role_append')) this.db.exec(`UPDATE sessions SET role_append = NULL WHERE role_append IS NOT NULL`)
        },
      },
      {
        to: 81,
        breaksOlderReaders: false,
        /**
         * A session's level and star (#2633, docs/agent-host/tool-profiles.md "Levels" and "Stars"): `level`, fixed when a session is
         * made, is its height in its project's sidebar, and how deep sessions may start others is counted by it; `starred` keeps a
         * session the person marked on top and out of the archive. The levels of the sessions there are now are read once from the
         * tree the sidebar draws (`sidebarParentOf`, frozen here): a session under another of its project is one deeper, one with
         * none is 1, and an app's session with none is 2, as it hangs under its app. No session is starred yet.
         *
         * **Not breaking.** Two columns added; a build the floor admits names its columns and never these. A session such a build
         * makes after a rollback has no level, which reads as unknown, so it starts no others until the person starts it again.
         */
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all().map((c) => c.name)
          if (!cols.includes('level')) this.db.exec(`ALTER TABLE sessions ADD COLUMN level INTEGER`)
          if (!cols.includes('starred')) this.db.exec(`ALTER TABLE sessions ADD COLUMN starred INTEGER NOT NULL DEFAULT 0`)
          this.levelsFromTheTree(cols)
        },
      },
      {
        to: 82,
        breaksOlderReaders: false,
        /**
         * The person's chains go (#2633, design §8 and §11): the Inbox reads one mail at a time, and what a chain's Mark done or Drop left is
         * moved once onto its mails. In a chain the person closed (`facts.closed` on its root), each mail sent at or before the close is read
         * by the person, and its needs-reply mark, where still up, comes off as the close took it off: on mail to the person it is handled
         * (`done`), on mail the person sent withdrawn. A mail sent after the close stays as it is, as it did; a row answered since is left alone.
         *
         * **Not breaking.** Only values every build the floor (75) admits writes itself; `facts.closed` stays, so such a build after a rollback
         * still shows the chain done.
         */
        run: () => this.chainsDoneByMail(),
      },
      {
        to: 83,
        breaksOlderReaders: false,
        /**
         * Mail has two kinds (#2633, owner 12-06): a message and Centralu's notice. Tasks, reports and the Inbox's Tasks go, and so do the words
         * earlier builds left that only they read. A task is a message that needs a reply; a report is a message, a reply to the task it answers
         * (`reply_to` kept), needing none. `facts.legacyKind`, the word a thread message had before step 75, goes. A row settled `reported` is
         * `answered`, as a reply answers a message now. A row settled `gone` (its session went) is `done`, as this build settles what waited on
         * an archived session, so a session restored gets it. A row settled `legacy` (step 75's move) is open again where it still waited on
         * someone: a held answer is on it (`answerHeld`), or it is the person's and its message needed their reply as written, which their
         * Inbox still showed (a task to the person did not stand there, so it does not now); any other is `done`. One mapping
         * (`store/old-mail-words.ts`), which each open runs again for what a rolled-back build wrote after this step.
         *
         * **Not breaking.** Only kinds and words every build the floor (75) admits writes itself, read there as it reads its own: such a build
         * after a rollback lists a former task as a question and a former report as a message, and a task the person sent that was reported
         * shows answered rather than waiting for their review. It also loses what it reads off kind `task`: its `firstTask` finds no parent
         * for a session a hub's session started here (its `to: "parent"` mail has none; the parent's replies do not wake it as a parent's;
         * a hub's handoff does not move that start), and its delegation readers list no open work. This build writes no `task`, so its own
         * children are so after a rollback anyway (docs/agent-host/store-migrations.md, the row of step 83).
         */
        run: () => this.twoKinds(),
      },
    ]
  }

  /** Step 83: tasks and reports as messages, and the settled words and facts no build reads now as the nearest it does */
  private twoKinds(): void {
    if (this.hasTable('mail') && this.hasTable('mail_recipients')) rewriteOldMailWords(this.db)
  }

  /** Step 82: in each chain the person closed, the mails sent at or before the close: the person's rows read, and each open mark settled as the close settled it */
  private chainsDoneByMail(): void {
    if (!this.hasTable('mail') || !this.hasTable('mail_recipients')) return
    const rows = this.db
      .prepare<[], { id: string; recipient: string; at: number; watched: number; open: number }>(
        `SELECT m.id, r.recipient, json_extract(c.facts, '$.closed.at') AS at, (m.needs_reply = 1 OR m.kind = 'task') AS watched,
                (r.answer_id IS NULL AND COALESCE(r.settled, 'legacy') = 'legacy') AS open
           FROM mail m JOIN mail c ON c.id = m.root_id JOIN mail_recipients r ON r.message_id = m.id
          WHERE json_valid(c.facts) AND json_type(c.facts, '$.closed.at') IN ('integer', 'real')
            AND m.created_at <= json_extract(c.facts, '$.closed.at') AND (r.recipient = 'person' OR m.sender = 'person')`,
      )
      .all()
    const read = this.db.prepare(`UPDATE mail_recipients SET read_at = ? WHERE message_id = ? AND recipient = 'person' AND read_at IS NULL`)
    const settle = this.db.prepare(`UPDATE mail_recipients SET settled = ?, settled_at = ? WHERE message_id = ? AND recipient = ?`)
    for (const r of rows) {
      if (r.recipient === 'person') read.run(r.at, r.id)
      if (r.watched && r.open) settle.run(r.recipient === 'person' ? 'done' : 'withdrawn', r.at, r.id, r.recipient)
    }
  }

  /** Step 81: each session's level from the sidebar's tree as it is, the archived ones too, parents before children */
  private levelsFromTheTree(cols: readonly string[]): void {
    type Row = { id: string; projectId: string | null; appId: string | null; parentSessionId: string | null; askedBy: string | null; forkedFrom: string | null }
    // A column a partial schema (a test's) lacks reads as null
    const col = (name: string, as: keyof Row) => (cols.includes(name) ? `${name} as ${as}` : `NULL as ${as}`)
    // Archived sessions too, under the parents they were made under, so one restored keeps the level it was made at
    const rows = this.db
      .prepare<unknown[], Row>(
        `SELECT id, ${col('project_id', 'projectId')}, ${col('app_id', 'appId')}, ${col('parent_session_id', 'parentSessionId')},
                ${col('asked_by_session_id', 'askedBy')}, ${col('forked_from_session_id', 'forkedFrom')}
         FROM sessions`,
      )
      .all()
    const byId = new Map(rows.map((r) => [r.id, r]))
    const parentOf = (r: Row) =>
      [r.forkedFrom, r.parentSessionId, r.askedBy].find((id): id is string => !!id && id !== r.id && byId.get(id)?.projectId === r.projectId) ?? null
    const levels = new Map<string, number>()
    const levelOf = (r: Row, path: Set<string>): number => {
      const known = levels.get(r.id)
      if (known !== undefined) return known
      const parent = parentOf(r)
      const above = parent && !path.has(parent) ? byId.get(parent) : undefined
      // A loop, which no build made, is cut where it closes
      const level = above ? levelOf(above, new Set(path).add(r.id)) + 1 : r.appId ? 2 : 1
      levels.set(r.id, level)
      return level
    }
    const set = this.db.prepare(`UPDATE sessions SET level = ? WHERE id = ?`)
    for (const r of rows) set.run(levelOf(r, new Set([r.id])), r.id)
  }
}
