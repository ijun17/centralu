import type Database from 'better-sqlite3'

/** One row of app_permissions — the same shape as the runtime's `CapabilityDecision` (locked together structurally, M4 D-4) */
export type AppPermissionRecord = { capability: string; text: string; decision: 'allow' | 'deny'; stamp: string; decidedAt: number }

/** One row of approval_rules, as the settings screen lists it */
export type ApprovalRuleRow = {
  id: number
  scope: string
  matcher: string
  decision: string
  projectId: string | null
  sessionId: string | null
  createdAt: number
}

/** What the person has answered: "always" rules, an app's capability requests, and one project reaching another */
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

  /** Newest first; rules made in the same millisecond by the order they were made, so two reads list them alike (#2701) */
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

  /** A rule has to be deletable — saving without being able to delete would make "show the outcome" only half true */
  deleteApprovalRule(id: number): void {
    this.db.prepare(`DELETE FROM approval_rules WHERE id = ?`).run(id)
  }

  // ── The person's answers to an app's capability requests (M4 D-4) — this store fills in the runtime's `CapabilityBook` ──

  getAppPermission(appKey: string, capability: string): AppPermissionRecord | null {
    const row = this.db
      .prepare<unknown[], AppPermissionRecord>(
        `SELECT capability, text, decision, uses_stamp as stamp, decided_at as decidedAt FROM app_permissions WHERE app_key = ? AND capability = ?`,
      )
      .get(appKey, capability)
    return row ?? null
  }

  putAppPermission(appKey: string, projectId: string | null, r: AppPermissionRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO app_permissions (app_key, project_id, capability, text, decision, uses_stamp, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(appKey, projectId, r.capability, r.text, r.decision, r.stamp, r.decidedAt)
  }

  forgetAppPermission(appKey: string, capability: string): void {
    this.db.prepare(`DELETE FROM app_permissions WHERE app_key = ? AND capability = ?`).run(appKey, capability)
  }

  listAppPermissions(appKey: string): AppPermissionRecord[] {
    return this.db
      .prepare<unknown[], AppPermissionRecord>(
        `SELECT capability, text, decision, uses_stamp as stamp, decided_at as decidedAt FROM app_permissions WHERE app_key = ? ORDER BY decided_at DESC`,
      )
      .all(appKey)
  }
}
