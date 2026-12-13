import type { SessionInfo, ToolName } from '@cc/protocol'

export const START_AGENT_MODEL_CHECK_MS = 3_000

export const ASSISTANT_PLACE = ''

export function assistantPlace(caller: SessionInfo): { id: string; name: string; path: string; trusted: true; defaultTool: ToolName } {
  return { id: ASSISTANT_PLACE, name: 'a folder of its own, outside any project', path: '', trusted: true, defaultTool: caller.tool }
}
