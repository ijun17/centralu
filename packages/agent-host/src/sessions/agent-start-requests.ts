import type { AgentStartRecord, AgentStartRequest } from './agent-start-record.js'
import type { DelegationHost } from './delegation-host.js'
import { agentStartPersonText } from './start-agent-terms.js'

/** A child made and given its task: it works, and its reply comes to its starter by mail (design §5.3) */
export type AgentChildMade = { child: { id: string; name: string; tool: string }; notice: string | undefined; taskMail: string }

/**
 * A start_agent request that outlives its call (#673): kept in memory while its card stands or its worktree is set up, ended once
 * with the reason told, or withdrawn. A host restart tells the caller nothing (design §5.7) and raises no card again (owner 12-05 Q4).
 * What it reaches of the manager is `DelegationHost`.
 */
export class AgentStartRequests {
  constructor(private readonly host: DelegationHost) {}

  /** A start_agent request whose card now stands (#673): kept in memory until it ends */
  openAgentStart(req: AgentStartRequest): AgentStartRecord {
    const rec: AgentStartRecord = { req }
    this.host.children.addAgentStart(rec)
    return rec
  }

  /**
   * How a start_agent request ended (#673), once: the record goes, and unless a session started, the person is shown why in the caller's session.
   * The call answered "pending" (design §3: a start never waits), so the caller hears how it ended by a notice (design §12).
   * `onCard`: the card says how it ended, and no line repeats it (#2360). `error` null: the caller was deleted, so nobody is told.
   */
  endAgentStart(requestId: string | undefined, ended: { childId: string; taskMail: string; note?: string } | { error: string | null; person: string; onCard?: boolean }): void {
    const rec = requestId ? this.host.children.agentStarts.get(requestId) : undefined
    if (!rec) return
    this.host.children.dropAgentStart(rec.req.requestId)
    const { callerId } = rec.req
    if ('childId' in ended) {
      const child = this.host.meta.get(ended.childId)
      const project = child?.projectId ? this.host.store.projects.listProjects().find((p) => p.id === child.projectId)?.name ?? null : null
      if (child) this.host.tellStart(callerId, { started: { session: { id: child.id, name: child.name }, taskMail: ended.taskMail, ...(ended.note ? { note: ended.note } : {}), project, machine: null, worktree: !!rec.req.worktreeBranch } })
      return
    }
    if (!ended.onCard) {
      this.host.onEvent({ type: 'notice', sessionId: callerId, level: 'warning', from: 'Centralu', label: 'agent request', audience: 'you', text: ended.person })
    }
    if (ended.error !== null) this.host.tellStart(callerId, { notStarted: { task: rec.req.task, why: ended.error } })
  }

  /**
   * Withdraws a request's card, when the session that asked is deleted or its project untrusted (#673): the card closes,
   * the request ends with what the person is shown for `how`, and whatever waits on the card hears no answer.
   */
  withdrawAgentStart(requestId: string, error: string | null, how: 'deleted' | 'untrusted'): void {
    const rec = this.host.children.agentStarts.get(requestId)
    if (!rec) return
    this.endAgentStart(requestId, { error, person: agentStartPersonText(rec.req, how) })
    this.host.hostCards.withdrawHostAsk(requestId)
  }
}
