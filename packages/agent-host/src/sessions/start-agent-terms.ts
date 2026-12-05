/*
 * What a start's modules share (#428): the model check's bound and the place of the Assistant's children.
 */
import type { SessionInfo, ToolName } from '@cc/protocol'

/** How long start_agent waits for a model list to check the model and effort asked for, before it starts anyway (#660) */
export const START_AGENT_MODEL_CHECK_MS = 3_000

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
