import type { ApprovalDetail } from '@cc/protocol'

/** A start_agent request waiting on the person's card (#673): everything the start needs once allowed */
export type AgentStartRequest = {
  requestId: string
  callerId: string
  projectId: string
  tool: string
  model?: string
  effort?: string
  worktreeBranch?: string
  task: string
  unchecked?: string
  /** start_agent's code intelligence choice (#686) */
  lsp?: boolean
  /** The name the child starts with (#861): the caller's, or one made from its task; absent for a worktree child named by its branch */
  name?: string
  detail: Extract<ApprovalDetail, { kind: 'agent_start' }>
}

/** One such request while its card stands or its worktree is set up (`ChildOwnership.agentStarts`); it goes when it ends */
export type AgentStartRecord = {
  req: AgentStartRequest
}
