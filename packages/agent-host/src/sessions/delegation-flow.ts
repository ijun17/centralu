import type { ChildRunResult } from '../adapters/contract.js'
import type { Delegation } from './child-ownership.js'
import type { DelegatedWork } from './delegation-host.js'
import { AgentRunWait } from './app-agents.js'
import { turnAnswer } from './turn-answer.js'
import type { DelegationHost } from './delegation-host.js'
import { AgentStartFlow } from './start-agent-flow.js'
import { AgentSessionActions } from './agent-session-actions.js'
import { RemoteAgents } from './remote-agents.js'

// Moved with start_agent (#850); still importable from here
export type { DelegationHost } from './delegation-host.js'
export { ASK_THE_PERSON, agentStartPersonText } from './start-agent-flow.js'

/**
 * The work one session gives another (#428): a start and its requests (#561, #673, #686) and a stop or an archive of a child (#561), over
 * `ChildOwnership`. What it reaches of the manager is `DelegationHost`.
 */
export class DelegationFlow {
  /** start_agent and its requests (start-agent-flow.ts, #850) */
  readonly starts: AgentStartFlow
  /** agent_session's actions (agent-session-actions.ts) */
  private readonly actions: AgentSessionActions
  /** The children start_agent starts on linked machines, and agent_session on them (remote-agents.ts, #1038) */
  readonly remote: RemoteAgents

  constructor(private readonly host: DelegationHost) {
    this.starts = new AgentStartFlow(host, this)
    this.actions = new AgentSessionActions(host, this)
    this.remote = new RemoteAgents(host, this.starts)
  }

  /**
   * Reads each turn's answer on its own (#428), from the session's record as it is when the reader is made: queued turns
   * have no new stored user row (their input was recorded before the previous answer), so each read starts after the
   * last one
   */
  answerReader(sessionId: string): () => string {
    let after = this.host.meta.get(sessionId)?.lastSeq ?? 0
    return () => {
      const answer = turnAnswer(this.host.store.messages.loadMessages(sessionId, 50), { afterSeq: after })
      after = this.host.meta.get(sessionId)?.lastSeq ?? after
      return answer
    }
  }

  /** Records the caller's work on a session: the wait on its turn. The task itself is mail, which the delivery gives it (design §5.3) */
  delegate(w: DelegatedWork): Delegation {
    return this.startDelegation(w.key, w.callerId, w.sessionId, w.target, w.agent)
  }

  /** Registers the wait on the delegated session's turn (the same watcher an app's agent uses, `AgentRunWait`); only `delegate` calls it, tests aside */
  startDelegation(key: string, callerId: string, sessionId: string, target: { id: string; name: string; path: string }, agent = false): Delegation {
    let notice: string | undefined
    const wait = new AgentRunWait((message) => (notice = message), () => this.host.meta.get(sessionId)?.name ?? 'the session', undefined, this.answerReader(sessionId))
    const d: Delegation = {
      callerId,
      sessionId,
      target,
      wait,
      get settled() { return wait.finished },
      notice: () => notice,
      outcome: wait.done.then(
        (r) => ({ ok: true as const, answer: r.answer }),
        (e: Error) => ({ ok: false as const, error: e.message }),
      ),
      stop: (why) => {
        if (d.settled) return
        wait.fail(new Error(`${why}, so the delegated turn was stopped`))
        try {
          this.host.handles.get(sessionId)?.interrupt()
        } catch {
          // The session has already gone down — there is nothing left to stop
        }
      },
      ...(agent ? { agent: true } : {}),
    }
    void d.outcome.then(() => {
      if (this.host.agentRuns.get(sessionId) === wait) this.host.agentRuns.delete(sessionId)
    })
    this.host.agentRuns.set(sessionId, wait)
    this.host.children.setDelegation(key, d)
    return d
  }

  /** `AgentSessionActions.agentSession` (agent-session-actions.ts), kept on the flow for its callers */
  agentSession(...a: Parameters<AgentSessionActions['agentSession']>): ReturnType<AgentSessionActions['agentSession']> {
    return this.actions.agentSession(...a)
  }

  /** A child given its task: it works, and its reply comes to the caller by mail */
  agentWorking(d: Delegation): ChildRunResult {
    const child = this.host.meta.get(d.sessionId)
    return { ok: true, state: 'working', sessionId: d.sessionId, sessionName: child?.name ?? d.sessionId, tool: child?.tool ?? '', reported: true }
  }
}
