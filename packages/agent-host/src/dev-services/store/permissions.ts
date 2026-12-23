import type Database from 'better-sqlite3'

export type ApprovalRuleRow = {
  id: number
  scope: string
  matcher: string
  decision: string
  projectId: string | null
  sessionId: string | null
  createdAt: number
}

export class PermissionRecords {
  constructor(private readonly db: Database.Database) {}

  addApprovalRule(r: {
    scope: string
    projectId?: string
    sessionId?: string
    matcher: string
    decision: string
  }): void {
    this.db
      .prepare(
        `INSERT INTO approval_rules (scope, project_id, session_id, matcher, decision, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(r.scope, r.projectId ?? null, r.sessionId ?? null, r.matcher, r.decision, Date.now())
  }

  listApprovalRules(): ApprovalRuleRow[] {
    return this.db
      .prepare<unknown[], ApprovalRuleRow>(
        `SELECT id, scope, matcher, decision, project_id as projectId, session_id as sessionId,
                created_at as createdAt
         FROM approval_rules
         WHERE session_id IS NULL OR session_id NOT IN (SELECT id FROM sessions WHERE deleted_at IS NOT NULL)
         ORDER BY created_at DESC, id DESC`,
      )
      .all()
  }

  deleteApprovalRule(id: number): void {
    this.db.prepare(`DELETE FROM approval_rules WHERE id = ?`).run(id)
  }
}
