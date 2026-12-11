import { ChildOwnership } from './child-ownership.js'
import type { ChildrenDeps, SessionChildren } from './port.js'
import { AgentStartFlow } from './start-agent-flow.js'

export type { ChildrenDeps, SessionChildren } from './port.js'

/** The children module, built once for the host (docs/architecture.md §2) */
export function wire(deps: ChildrenDeps): SessionChildren {
  const starts = new AgentStartFlow(deps.host, deps.modules)
  return {
    start: (callerId, opts) => starts.startAgent(callerId, opts),
    choiceError: (...a) => starts.choiceError(...a),
    children: new ChildOwnership(),
  }
}
