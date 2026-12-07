import { AgentStartFlow, type AgentStartFlowHost } from './start-agent-flow.js'
import { RemoteAgents, type RemoteAgentsHost } from '../remote-agents.js'

/**
 * The work one session gives another (#428): a start and its requests (#561, #673, #686), here and on linked machines. What it reaches
 * of the manager is its two flows' hosts.
 */
export class DelegationFlow {
  /** start_agent and its requests (start-agent-flow.ts, #850) */
  readonly starts: AgentStartFlow
  /** The children start_agent starts on linked machines, and agent_session on them (remote-agents.ts, #1038) */
  readonly remote: RemoteAgents

  constructor(host: AgentStartFlowHost & RemoteAgentsHost) {
    this.starts = new AgentStartFlow(host)
    this.remote = new RemoteAgents(host)
  }
}
