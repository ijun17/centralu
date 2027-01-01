import type Database from 'better-sqlite3'

export type ReportLink = { sessionId: string | null; projectId: string | null }

export class ReportLinkRecords {
  constructor(private readonly db: Database.Database) {}

  link(name: string, sessionId: string, projectId: string | null, at: number): boolean {
    return this.db.prepare(`INSERT OR IGNORE INTO report_links (name, session_id, project_id, linked_at) VALUES (?, ?, ?, ?)`).run(name, sessionId, projectId, at).changes > 0
  }

  all(): Map<string, ReportLink> {
    const rows = this.db
      .prepare<[], { name: string; sessionId: string | null; projectId: string | null }>(`SELECT name, session_id AS sessionId, project_id AS projectId FROM report_links`)
      .all()
    return new Map(rows.map((r) => [r.name, { sessionId: r.sessionId, projectId: r.projectId }]))
  }

  keepOnly(names: readonly string[]): void {
    const kept = new Set(names)
    const gone = [...this.all().keys()].filter((name) => !kept.has(name))
    const drop = this.db.prepare(`DELETE FROM report_links WHERE name = ?`)
    this.db.transaction(() => gone.forEach((name) => drop.run(name)))()
  }
}
