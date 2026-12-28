import type { SessionCore } from '../session-core.js'

export type ApprovalRulesHost = Pick<SessionCore, 'store'>

export class ApprovalRules {
  constructor(private readonly host: ApprovalRulesHost) {}

  listApprovalRules(): {
    id: number
    scope: 'session' | 'project'
    matcher: string
    decision: string
    createdAt: number
    projectId: string | null
    sessionId: string | null
  }[] {
    return this.host.store
      .permissions.listApprovalRules()
      .filter((r) => r.matcher)
      .map((r) => ({
        id: r.id,
        scope: r.scope as 'session' | 'project',
        matcher: r.matcher,
        decision: r.decision,
        createdAt: r.createdAt,
        projectId: r.projectId,
        sessionId: r.sessionId,
      }))
  }

  deleteApprovalRule(id: number): void {
    this.host.store.permissions.deleteApprovalRule(id)
  }
}
