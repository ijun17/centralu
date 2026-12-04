import { liveBackgroundTasks, isAssistantKind, type SessionInfo } from '@cc/protocol'
import type { AgentSessionOpts, ChildRunResult } from '../adapters/contract.js'
import { taskList, type BackgroundStops } from './background-stops.js'
import type { DelegationHost } from './delegation-host.js'
import { notStartedHere, type RemoteAgents } from './remote-agents.js'

/** What a stop or an archive reaches of the rest of the delegation flow (`DelegationFlow`): the stops of background work, and children on linked machines */
export type AgentSessionDelegations = Pick<BackgroundStops, 'restingWork' | 'stopOwnWork'> & { readonly remote: RemoteAgents }

/**
 * A stop or an archive of a session the caller started (design §6; `sessions` stop and archive). Moved out of `DelegationFlow` as it
 * was (#428); what it reaches of the rest of the flow is `AgentSessionDelegations`, of the manager `DelegationHost`.
 */
export class AgentSessionActions {
  constructor(
    private readonly host: DelegationHost,
    private readonly flow: AgentSessionDelegations,
  ) {}

  /**
   *   stop    stops the turn the caller gave it; a turn the person started there is theirs
   *   delete  archives a child, stopping it first; a worktree child's branch is set aside (#608)
   */
  async agentSession(callerId: string, opts: AgentSessionOpts): Promise<ChildRunResult> {
    // A child started on a linked machine (#1038): followed through the link. Its id is a linked machine's, `<machine>.<id>`
    const remote = opts.sessionId.includes('.') ? this.flow.remote.of(opts.sessionId) : undefined
    if (remote) return this.flow.remote.agentSession(callerId, remote, opts)
    const caller = this.host.meta.get(callerId)
    const child = this.host.meta.get(opts.sessionId)
    if (!caller || !child || !ownChild(caller, child)) return { ok: false, error: notStartedHere(opts.sessionId) }
    const key = `${callerId}>${child.id}`
    const d = this.host.children.delegations.get(key)
    switch (opts.action) {
      case 'stop': {
        // The mail it sent that waits for the child's reply is withdrawn first, whatever else runs: the child is not told (W15)
        const withdrawn = this.host.withdrawMail(callerId, child.id)
        if ((!d || d.settled) && withdrawn > 0) {
          return { ok: true, state: 'stopped', sessionId: child.id, sessionName: child.name, tool: child.tool }
        }
        // Its turn over, only its own background work left (#718): that is what is running
        const resting = !d || d.settled ? this.flow.restingWork(child, callerId) : []
        if (resting.length) return this.flow.stopOwnWork(child, resting)
        if (!d || d.settled) return { ok: false, error: `Nothing you gave "${child.name}" is running.` }
        d.stop('the session that started it stopped it')
        await d.outcome
        this.host.children.dropDelegation(key, d)
        return { ok: true, state: 'stopped', sessionId: child.id, sessionName: child.name, tool: child.tool }
      }
      case 'delete': {
        if (!child.worktree) {
          await this.host.trashSession(child.id)
          if (d) this.host.children.dropDelegation(key, d)
          return { ok: true, state: 'deleted', sessionId: child.id, sessionName: child.name, tool: child.tool }
        }
        // A timer the tool held (`/loop`) does not hold the cleanup (#718): it ends with the process, and the caller is told
        const timers = this.host.handles.has(child.id) ? liveBackgroundTasks(child.backgroundTasks).filter((t) => t.timer) : []
        const r = await this.host.worktrees.cleanUpWorktreeChild(child)
        if (!r.ok) return r
        if (d) this.host.children.dropDelegation(key, d)
        const note = [r.note, timers.length ? `Its timers ended with its process: ${taskList(timers)}.` : ''].filter(Boolean).join(' ')
        return { ok: true, state: 'deleted', sessionId: child.id, sessionName: child.name, tool: child.tool, branch: r.branch, setAside: r.setAside, ...(r.warning ? { warning: r.warning } : {}), ...(note ? { note } : {}) }
      }
      default:
        return { ok: false, error: 'Unknown action.' }
    }
  }
}

/** The caller's own child (#1948): started by it (`askedBy`) in its project, or for the Assistant outside any project (#853) */
function ownChild(caller: SessionInfo, child: SessionInfo): boolean {
  return child.askedBy === caller.id && child.projectId === caller.projectId && (!!caller.projectId || isAssistantKind(caller.kind))
}
