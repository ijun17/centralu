import { z } from 'zod'
import { ApprovalDetail } from '@cc/protocol'

/**
 * A start_agent request waiting on the person's card (#673), as stored in `agent_start_requests`: everything the start needs
 * once allowed, so a host that takes over after a swap or restart can raise the card again and start the child. Read back
 * by docs/stored-shapes.md "The rules": a field the start acts on that does not read refuses the whole request, since the
 * card (`detail`) would show one start and the person's Allow begin another; a newer build's fields are kept.
 */
export const AgentStartRequest = z.looseObject({
  requestId: z.string(),
  callerId: z.string(),
  projectId: z.string(),
  tool: z.string(),
  model: z.string().optional(),
  effort: z.string().optional(),
  worktreeBranch: z.string().optional(),
  task: z.string(),
  /** A note the answer carries, and nothing the start acts on */
  unchecked: z.string().optional().catch(undefined),
  /** start_agent's code intelligence choice (#686) */
  lsp: z.boolean().optional(),
  /** The name the child starts with (#861): the caller's, or one made from its task; absent for a worktree child named by its branch */
  name: z.string().optional(),
  /** Allowed and waiting only for memory (#686): started without a new card. Anything but `true` asks again */
  allowed: z.literal(true).optional().catch(undefined),
  detail: z.custom<Extract<ApprovalDetail, { kind: 'agent_start' }>>((d) => ApprovalDetail.safeParse(d).data?.kind === 'agent_start'),
})
export type AgentStartRequest = z.infer<typeof AgentStartRequest>

/** One such request while this host serves it (`ChildOwnership.agentStarts`) */
export type AgentStartRecord = {
  req: AgentStartRequest
  /** The call that raised it has answered "pending" (#673): how it ends is told to the caller as a message */
  detached: boolean
  ended?: { childId: string } | { error: string }
  /** Resolves when the start ends (agent_session waits on it) */
  done: Promise<void>
  end: () => void
  /** Allowed, and queued until memory recovers (#686): what was read when it was queued */
  lowMemory?: LowMemory
  /** Ends the wait for memory, when the request ends another way (withdrawn, the caller deleted) */
  stopWaiting?: () => void
  /** The caller's waits on the handle now, ended when a handoff gives the request to another session (#693) */
  leaving?: Set<() => void>
}

/** A start queued for memory (#686), as the caller reads it */
export type LowMemory = { available: string; floor: string; maxWaitMinutes: number }
