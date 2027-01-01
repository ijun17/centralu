import type { StartForHubParams } from '@cc/protocol'
import type { StartingHub } from '../session-start.js'
import type { StartAgentOpts } from './agent-choices.js'
import type { ChildRunResult } from '../ports.js'
export type { AgentStarted, StartAgentOpts }
import type { ChildOwnership } from './child-ownership.js'
import type { AgentStarted, AgentStartFlowHost, AgentStartFlowOwn } from './start-agent-flow.js'
import type { StartForHubDeps } from './start-for-hub.js'
import type { SessionsModules } from '../other-modules.js'

export type SessionChildren = {
  start(callerId: string, opts: StartAgentOpts): Promise<ChildRunResult>
  startForHub(hub: StartingHub, params: StartForHubParams, wanted?: AbortSignal): Promise<AgentStarted>
  startForPerson(projectId: string, task: string): Promise<AgentStarted>
  choiceError(tool: string, model: string | undefined, effort: string | undefined, onModel: string | undefined): Promise<string | null>
  readonly children: Pick<ChildOwnership, 'turnEnded' | 'noteContinuedCut' | 'dropContinuedCut' | 'forgetHandedOver' | 'moveOwner'>
}

export type ChildrenDeps = { readonly host: AgentStartFlowHost; readonly own: () => AgentStartFlowOwn & ReturnType<StartForHubDeps['own']>; readonly modules: () => SessionsModules }
