import { rewriteOldMailWords } from '../old-mail-words.js'
import { MigrationRange, type MigrationStep } from './context.js'

export class StepsV80 extends MigrationRange {
  steps(): MigrationStep[] {
    return [
      {
        to: 80,
        breaksOlderReaders: false,
        run: () => {
          const cols = this.db.prepare<unknown[], { name: string }>(`PRAGMA table_info(sessions)`).all().map((c) => c.name)
          if (cols.includes('scope_session_ids')) this.db.exec(`UPDATE sessions SET scope_session_ids = NULL WHERE scope_session_ids IS NOT NULL`)
          if (cols.includes('role_append')) this.db.exec(`UPDATE sessions SET role_append = NULL WHERE role_append IS NOT NULL`)
        },
      },
      {
        to: 81,
        breaksOlderReaders: false,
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
        run: () => this.chainsDoneByMail(),
      },
      {
        to: 83,
        breaksOlderReaders: false,
        run: () => this.twoKinds(),
      },
      {
        to: 84,
        breaksOlderReaders: false,
        run: () => {
          this.addColumn('sessions', 'turn_by', 'TEXT')
          this.addColumn('sessions', 'turn_by_seq', 'INTEGER')
        },
      },
      {
        to: 85,
        breaksOlderReaders: false,
        run: () => {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS report_links (
              name TEXT PRIMARY KEY,
              session_id TEXT,
              project_id TEXT,
              linked_at INTEGER NOT NULL
            )
          `)
        },
      },
    ]
  }

  private twoKinds(): void {
    if (this.hasTable('mail') && this.hasTable('mail_recipients')) rewriteOldMailWords(this.db)
  }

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

  private levelsFromTheTree(cols: readonly string[]): void {
    type Row = { id: string; projectId: string | null; appId: string | null; parentSessionId: string | null; askedBy: string | null; forkedFrom: string | null }
    const col = (name: string, as: keyof Row) => (cols.includes(name) ? `${name} as ${as}` : `NULL as ${as}`)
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
      const level = above ? levelOf(above, new Set(path).add(r.id)) + 1 : r.appId ? 2 : 1
      levels.set(r.id, level)
      return level
    }
    const set = this.db.prepare(`UPDATE sessions SET level = ? WHERE id = ?`)
    for (const r of rows) set.run(levelOf(r, new Set([r.id])), r.id)
  }
}
