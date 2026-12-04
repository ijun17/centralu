import type { DelegationHost } from './delegation-host.js'
import { AgentStartFlow } from './start-agent-flow.js'
import { RemoteAgents } from './remote-agents.js'

// Moved with start_agent (#850); still importable from here
export type { DelegationHost } from './delegation-host.js'
export { ASK_THE_PERSON, agentStartPersonText } from './start-agent-flow.js'

/**
 * The work one session gives another (#428): a start and its requests (#561, #673, #686), here and on linked machines. What it reaches
 * of the manager is `DelegationHost`.
 */
export class DelegationFlow {
  /** start_agent and its requests (start-agent-flow.ts, #850) */
  readonly starts: AgentStartFlow
  /** The children start_agent starts on linked machines, and agent_session on them (remote-agents.ts, #1038) */
  readonly remote: RemoteAgents

  constructor(host: DelegationHost) {
    this.starts = new AgentStartFlow(host, this)
    this.remote = new RemoteAgents(host)
  }
}
