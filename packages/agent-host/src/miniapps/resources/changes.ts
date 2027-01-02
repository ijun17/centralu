import type { NormalizedEvent } from '@cc/protocol'
import { gitUri, SESSIONS_URI, transcriptUri } from './uris.js'

export type Touches = 'sessions' | 'transcript' | 'git'

const NOTHING: readonly Touches[] = []
const ROW: readonly Touches[] = ['sessions']
const WORDS: readonly Touches[] = ['transcript']
const ROW_AND_WORDS: readonly Touches[] = ['sessions', 'transcript']

export const TOUCHES: Record<NormalizedEvent['type'], readonly Touches[]> = {
  message_delta: WORDS,
  reasoning_delta: WORDS,
  tool_call: WORDS,
  tool_result: ['transcript', 'git'],
  user_message: WORDS,
  message_image: WORDS,
  miniapp_view: WORDS,
  notice: WORDS,
  compaction: WORDS,
  conversation_reset: WORDS,
  history_synced: WORDS,
  handoff: ROW_AND_WORDS,
  approval_request: ROW_AND_WORDS,
  approval_resolved: ROW_AND_WORDS,
  question_request: ROW_AND_WORDS,
  question_resolved: ROW_AND_WORDS,
  error: ROW_AND_WORDS,
  turn_complete: ['sessions', 'transcript', 'git'],
  state_change: ROW_AND_WORDS,
  session_live: ROW,
  interruption: ROW,
  limit_reached: ROW,
  background_tasks: ROW,
  session_title: ROW,
  session_created: ROW,
  session_deleted: ROW,
  session_handed_off: ROW,
  session_owner: ROW,
  worktree_merged: ROW,
  worktree_pr: ROW,
  mail_changed: ROW,
  projects_changed: ROW,
  files_touched: ['git'],
  fs_changed: ['git'],
  activity: NOTHING,
  agents_changed: NOTHING,
  agent_version: NOTHING,
  agent_versions: NOTHING,
  assistant_proposals_changed: NOTHING,
  context_update: NOTHING,
  miniapps_changed: NOTHING,
  miniapp_runs_changed: NOTHING,
  miniapp_state_changed: NOTHING,
  goal: NOTHING,
  grid_changed: NOTHING,
  host_credential_used: NOTHING,
  host_handover: NOTHING,
  host_request: NOTHING,
  host_request_resolved: NOTHING,
  machine_resync: NOTHING,
  machine_status: NOTHING,
  page_question: NOTHING,
  pages_changed: NOTHING,
  plan_update: NOTHING,
  prefs_changed: NOTHING,
  programs_changed: NOTHING,
  reports_changed: NOTHING,
  schedules_changed: NOTHING,
  session_starred: NOTHING,
  settings_changed: NOTHING,
  subagent_event: NOTHING,
  tool_output_delta: NOTHING,
  tool_setup: NOTHING,
  update_apply_go: NOTHING,
  update_apply_request: NOTHING,
  update_status: NOTHING,
  usage_update: NOTHING,
}

export type Changed = { uri: string; projectId: string }

export function rowsChangedSomewhere(e: NormalizedEvent): boolean {
  return e.type !== 'fs_changed' && e.sessionId === undefined && TOUCHES[e.type].includes('sessions')
}

export function changedBy(e: NormalizedEvent, projectOf: (sessionId: string) => string | null): Changed[] {
  const touches = TOUCHES[e.type]
  if (touches.length === 0) return []
  if (e.type === 'fs_changed') return [{ uri: gitUri(e.projectId), projectId: e.projectId }]
  const { sessionId } = e
  if (sessionId === undefined) return []
  const projectId = projectOf(sessionId)
  if (projectId === null) return []
  return touches.map((t) => ({ uri: t === 'sessions' ? SESSIONS_URI : t === 'transcript' ? transcriptUri(sessionId) : gitUri(projectId), projectId }))
}
