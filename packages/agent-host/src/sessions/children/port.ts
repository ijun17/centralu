import type { StartAgentOpts } from './agent-choices.js'
import type { ChildRunResult } from '../ports.js'
export type { StartAgentOpts }
import type { ChildOwnership } from './child-ownership.js'
import type { AgentStartFlowHost, AgentStartFlowOwn } from './start-agent-flow.js'
import type { SessionsModules } from '../other-modules.js'

export type SessionChildren = {
  start(callerId: string, opts: StartAgentOpts): Promise<ChildRunResult>
  choiceError(tool: string, model: string | undefined, effort: string | undefined, onModel: string | undefined): Promise<string | null>
  readonly children: Pick<ChildOwnership, 'turnEnded' | 'noteContinuedCut' | 'dropContinuedCut' | 'forgetHandedOver' | 'moveOwner'>
}

export type ChildrenDeps = { readonly host: AgentStartFlowHost; readonly own: () => AgentStartFlowOwn; readonly modules: () => SessionsModules }
