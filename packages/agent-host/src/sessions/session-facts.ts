import type { SessionInfo, SessionKind } from '@cc/protocol'
import { appKeyOf, isAssistantKind, RESERVED_APP_IDS } from '@cc/protocol'
import { parseJson } from '../kernel/json.js'
import { asObj } from '../kernel/json-value.js'

/** What tells a session apart from an ordinary one: its kind, project, creating app (#81) and whether it builds that app */
export type SessionFacts = {
  kind: SessionKind
  projectId: string | null
  appId: string | null
  builder: boolean
}

/** Whether the stored builder map names this session: read so an old builder is never taken for an app's agent */
export function wasBuilder(stored: string | null, m: Pick<SessionInfo, 'id' | 'appId' | 'projectId'>): boolean {
  if (!m.appId) return false
  const map = asObj(parseJson(stored))
  return map[appKeyOf({ projectId: m.projectId, appId: m.appId })] === m.id
}

/** An agent session an external app asked for (M4 D-1): a worker the app owns that is no old builder; a reserved app id is never an external app (#372) */
export function isAppAgent(f: Pick<SessionFacts, 'kind' | 'appId' | 'builder'>): boolean {
  return !!f.appId && f.kind === 'worker' && !RESERVED_APP_IDS.includes(f.appId) && !f.builder
}

/**
 * An ordinary project worker (#2162): neither a builder nor an app's agent, the one answer for who a handoff may
 * reach (#320). An app's agent is never one: reading the project's conversations would carry them out to an app that
 * was never given them (M4 D-1, `appsFor`). A row alone knows a builder by its app id (`newEntry`)
 */
export function isOrdinary(f: { kind: unknown; builder?: boolean } & Pick<SessionFacts, 'projectId' | 'appId'>): boolean {
  const appOwned = !!f.appId && !RESERVED_APP_IDS.includes(f.appId)
  return f.kind === 'worker' && !!f.projectId && !appOwned && f.builder !== true
}

/** Whether a row is an Assistant: its kind, and no project. Two stand only during a replace, or after one a host left part way (#2798) */
export function isAssistantRow(m: Pick<SessionInfo, 'kind' | 'projectId'>): boolean {
  return isAssistantKind(m.kind) && !m.projectId
}

/** The Assistant's handoff note folder (#2783): it has no project, and the name is no project id, so the two never meet */
export const ASSISTANT_NOTE_SEAT = 'assistant'

/** Which note folder a session hands off from: its project's, the Assistant's own, or null for one that never hands off */
export function noteSeat(projectId: string | null, assistant: boolean): string | null {
  return projectId ?? (assistant ? ASSISTANT_NOTE_SEAT : null)
}

/** What decides a session's code intelligence (#686): whether it is a child, and the caller's choice for it */
export type CodeIntelligenceFacts = Pick<SessionFacts, 'kind' | 'appId'> & {
  askedBy: string | null
  lsp?: boolean
}

function isChildSession(f: CodeIntelligenceFacts): boolean {
  // Decided at creation, and no session is made a builder now
  return !!f.askedBy || isAppAgent({ ...f, builder: false })
}

/**
 * Whether a session starts with its language servers off (#686), decided once at creation. `tsserver` measured 0.5–1.1 GB per
 * child, about twice the CLI itself, and most children's tasks do well without: a child starts without unless its caller asks
 * (`lsp: true`). A session the person starts keeps the person's setting; `lsp: false` marks a child started in another project.
 */
export function codeIntelligenceOff(f: CodeIntelligenceFacts): boolean {
  return f.lsp === false || (isChildSession(f) && f.lsp !== true)
}

/** The setting holding `off` for a session created without code intelligence (#686): a setting, not a column, as only the launch reads it */
export const codeIntelligenceKey = (sessionId: string) => `code_intelligence:${sessionId}`

/** A worktree session's branch that was there before it (#1662), which an older build's cleanup reads to keep it: an app setting, gone with the session */
export const branchWasThereKey = (sessionId: string) => `worktree_branch_was_there:${sessionId}`
