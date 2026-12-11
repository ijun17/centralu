import type { StartAgentOpts } from './agent-choices.js'
import type { ChildRunResult } from '../ports.js'
export type { StartAgentOpts }
import type { ChildOwnership } from './child-ownership.js'
import type { AgentStartFlowHost } from './start-agent-flow.js'
import type { SessionsModules } from '../other-modules.js'

/** The children module (docs/architecture.md §2), as the other modules take it from `wire()` */
export type SessionChildren = {
  /** start_agent on this computer: a child made and given its task, its reply coming to its starter by mail (start-agent-flow.ts) */
  start(callerId: string, opts: StartAgentOpts): Promise<ChildRunResult>
  /** A model or effort a tool does not offer, worded as a start's refusal (`AgentStartFlow.choiceError`), or null */
  choiceError(tool: string, model: string | undefined, effort: string | undefined, onModel: string | undefined): Promise<string | null>
  /** Who owns a child session's work, in memory: a turn an update cut and continued, and what a handoff gave away */
  readonly children: Pick<ChildOwnership, 'turnEnded' | 'noteContinuedCut' | 'dropContinuedCut' | 'forgetHandedOver' | 'moveOwner'>
}

/** What the module is built from: the sessions' members the start reaches, read when used */
export type ChildrenDeps = { readonly host: AgentStartFlowHost; readonly modules: () => SessionsModules }
