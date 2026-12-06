import type { SessionInfo, ToolName } from '@cc/protocol'

/** How long start_agent waits for a model list to check the model and effort asked for, before it starts anyway (#660) */
export const START_AGENT_MODEL_CHECK_MS = 3_000

/** The place of the Assistant's children (#853), outside any project: its id keys the per-place ceiling and is a stored request's `projectId` */
export const ASSISTANT_PLACE = ''

/** The Assistant's place as a start reads a project; each child gets a folder of its own when it is made (`newAssistantAgentFolder`, #994) */
export function assistantPlace(caller: SessionInfo): { id: string; name: string; path: string; trusted: true; defaultTool: ToolName } {
  return { id: ASSISTANT_PLACE, name: 'a folder of its own, outside any project', path: '', trusted: true, defaultTool: caller.tool }
}
