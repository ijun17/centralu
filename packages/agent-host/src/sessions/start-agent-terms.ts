/*
 * What a start's modules share (#428): the model check's bound, the line that tells a refused model to ask the person, the
 * answers a standing request gives, and the place of the Assistant's children.
 */
import type { SessionInfo, ToolName } from '@cc/protocol'
import type { ChildRunResult } from '../adapters/contract.js'
import type { AgentStartRequest, LowMemory } from './agent-start-record.js'

/** How long start_agent waits for a model list to check the model and effort asked for, before it starts anyway (#660) */
export const START_AGENT_MODEL_CHECK_MS = 3_000

/**
 * Said to the calling model when start_agent is refused or cut short (#660). A model that reads only "could not" tends
 * to do the job with its own CLI's subagents, which the person does not see in the sidebar and did not agree to.
 */
export const ASK_THE_PERSON = 'Do not do this with your own subagents instead: tell the person what stopped it and let them decide.'


/**
 * The answer while a start waits on the person (#673), or on memory (#686): the request's id is the handle agent_session
 * follows
 */
export function agentStartPending(req: AgentStartRequest, lowMemory?: LowMemory): ChildRunResult {
  return { ok: true, state: 'pending', sessionId: req.requestId, sessionName: '', tool: req.detail.tool, ...(lowMemory ? { lowMemory } : {}) }
}

/** What the person reads in the caller's session when a start_agent request ends without a session (#673) */
export function agentStartPersonText(req: Pick<AgentStartRequest, 'detail'>, how: 'denied' | 'withdrawn' | 'cancelled' | 'deleted' | 'stopped' | 'untrusted' | 'failed', why?: string): string {
  const what = `The request to start ${req.detail.tool} (“${req.detail.text}”)`
  switch (how) {
    case 'denied':
      return `${what} was denied. The session was told; no agent was started.`
    case 'cancelled':
      return `${what} was withdrawn: the call that asked was cancelled before you answered. No agent was started.`
    case 'deleted':
      return `${what} was withdrawn: this session was deleted. No agent was started.`
    case 'stopped':
      return `${what} was withdrawn by this session. No agent was started.`
    case 'untrusted':
      return `${what} was withdrawn: the project is no longer trusted. The session was told; no agent was started.`
    case 'failed':
      return `${what} was allowed, but no agent was started: ${(why ?? '').slice(0, 300)}`
    default:
      return `${what} was withdrawn before you answered. No agent was started.`
  }
}

/**
 * The place of the Assistant's children (#853): outside any project, each child in a folder of its own, never the
 * Assistant's (`newAssistantAgentFolder`, #994). A child has no project, so the place's id is empty: it
 * keys the per-place ceiling and names no project on the card, and a stored request carries it as its `projectId`.
 */
export const ASSISTANT_PLACE = ''

/**
 * The Assistant's place as a start reads a project, with the Assistant's own tool as the default. It has no
 * folder: each child gets one of its own when it is made (`newAssistantAgentFolder`, #994)
 */
export function assistantPlace(caller: SessionInfo): { id: string; name: string; path: string; trusted: true; defaultTool: ToolName } {
  return { id: ASSISTANT_PLACE, name: 'a folder of its own, outside any project', path: '', trusted: true, defaultTool: caller.tool }
}

/** A start's setup: once its card stands (`requestId`), the call answers "pending" (`onAsking`) */
export type StartProgress = {
  requestId?: string
  onAsking?: () => void
  /** No card: the call answered while the child's new worktree is set up */
  settingUp?: true
  /** The pair card for another project stands (design §6): the call answered before any start request */
  pairCard?: true
}
