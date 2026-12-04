import { frameField, liveBackgroundTasks, isAssistantKind, type SessionInfo } from '@cc/protocol'
import type { AgentSessionOpts, ChildRunResult } from '../adapters/contract.js'
import type { DelegationHost } from './delegation-host.js'
import { notStartedHere, type RemoteAgents } from './remote-agents.js'

/** What an archive reaches of the rest of the delegation flow (`DelegationFlow`): children on linked machines */
export type AgentSessionDelegations = { readonly remote: RemoteAgents }

/** An archive of a session the caller started (design §6; `sessions` archive), its worktree's branch set aside (#608) */
export class AgentSessionActions {
  constructor(
    private readonly host: DelegationHost,
    private readonly flow: AgentSessionDelegations,
  ) {}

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
        const note = [r.note, timers.length ? `Its timers ended with its process: ${timers.map((t) => frameField(t.description)).join(', ')}.` : ''].filter(Boolean).join(' ')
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
