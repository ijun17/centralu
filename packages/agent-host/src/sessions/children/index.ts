import { ChildOwnership } from './child-ownership.js'
import type { ChildrenDeps, SessionChildren } from './port.js'
import { AgentStartFlow } from './start-agent-flow.js'
import { startForHub } from './start-for-hub.js'
import { startForPerson } from './start-for-person.js'

export type { ChildrenDeps, SessionChildren } from './port.js'

export function wire(deps: ChildrenDeps): SessionChildren {
  const starts = new AgentStartFlow(deps.host, deps.own, deps.modules)
  return {
    start: (callerId, opts) => starts.startAgent(callerId, opts),
    startForHub: (hub, params, wanted) => startForHub({ flow: starts, startTexts: deps.host.startTexts, own: deps.own, modules: deps.modules }, hub, params, wanted),
    startForPerson: (projectId, task) => startForPerson({ flow: starts, adapters: deps.host.adapters, modules: deps.modules }, projectId, task),
    choiceError: (...a) => starts.choiceError(...a),
    children: new ChildOwnership(),
  }
}
