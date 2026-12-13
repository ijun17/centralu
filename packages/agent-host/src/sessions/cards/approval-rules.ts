import type { SessionCore } from '../session-core.js'
import type { ApprovalScope } from '@cc/protocol'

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

  rulesFor(sessionId: string, projectId: string | null): string[] {
    return this.host.store
      .permissions.listApprovalRules()
      .filter((r) => r.decision === 'allow' && (r.scope === 'session' || r.scope === 'project'))
      .filter((r) => (r.sessionId ? r.sessionId === sessionId : r.projectId !== null && r.projectId === projectId))
      .map((r) => r.matcher)
      .filter(Boolean)
  }

  rememberAlways(sessionId: string, sessionProjectId: string | null, scope: ApprovalScope | undefined, matcher: string): void {
    const projectId = scope === 'project' ? sessionProjectId : null
    this.host.store.permissions.addApprovalRule({
      scope: projectId !== null ? 'project' : 'session',
      sessionId: projectId !== null ? undefined : sessionId,
      projectId: projectId ?? undefined,
      matcher,
      decision: 'allow',
    })
  }
}
