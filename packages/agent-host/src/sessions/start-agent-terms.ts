export const START_AGENT_MODEL_CHECK_MS = 3_000

export const ASSISTANT_PLACE = ''

export function assistantPlace(): { id: string; name: string; path: string; trusted: true } {
  return { id: ASSISTANT_PLACE, name: 'a folder of its own, outside any project', path: '', trusted: true }
}
