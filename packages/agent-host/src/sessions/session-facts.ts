import type { SessionInfo, SessionKind } from '@cc/protocol'
import { appKeyOf, isAssistantKind, RESERVED_APP_IDS } from '@cc/protocol'
import { parseJson } from '../kernel/json.js'
import { asObj } from '../kernel/json-value.js'

export type SessionFacts = {
  kind: SessionKind
  projectId: string | null
  appId: string | null
  builder: boolean
}

export function wasBuilder(stored: string | null, m: Pick<SessionInfo, 'id' | 'appId' | 'projectId'>): boolean {
  if (!m.appId) return false
  const map = asObj(parseJson(stored))
  return map[appKeyOf({ projectId: m.projectId, appId: m.appId })] === m.id
}

export function isAppAgent(f: Pick<SessionFacts, 'kind' | 'appId' | 'builder'>): boolean {
  return !!f.appId && f.kind === 'worker' && !RESERVED_APP_IDS.includes(f.appId) && !f.builder
}

export function isOrdinary(f: { kind: unknown; builder?: boolean } & Pick<SessionFacts, 'projectId' | 'appId'>): boolean {
  const appOwned = !!f.appId && !RESERVED_APP_IDS.includes(f.appId)
  return f.kind === 'worker' && !!f.projectId && !appOwned && f.builder !== true
}

export function isAssistantRow(m: Pick<SessionInfo, 'kind' | 'projectId'>): boolean {
  return isAssistantKind(m.kind) && !m.projectId
}

export function holdsConversation(m: Pick<SessionInfo, 'externalId' | 'importedFrom'>, externalId: string): boolean {
  return m.externalId === externalId || m.importedFrom === externalId
}

export const freshStartKey = (sessionId: string) => `fresh_start:${sessionId}`

export const ASSISTANT_NOTE_SEAT = 'assistant'

export function noteSeat(projectId: string | null, assistant: boolean): string | null {
  return projectId ?? (assistant ? ASSISTANT_NOTE_SEAT : null)
}

export type CodeIntelligenceFacts = Pick<SessionFacts, 'kind' | 'appId'> & {
  askedBy: string | null
  lsp?: boolean
}

function isChildSession(f: CodeIntelligenceFacts): boolean {
  return !!f.askedBy || isAppAgent({ ...f, builder: false })
}

export function codeIntelligenceOff(f: CodeIntelligenceFacts): boolean {
  return f.lsp === false || (isChildSession(f) && f.lsp !== true)
}

export const codeIntelligenceKey = (sessionId: string) => `code_intelligence:${sessionId}`

export const startingWorktreeKey = (sessionId: string) => `starting_worktree:${sessionId}`

export const branchWasThereKey = (sessionId: string) => `worktree_branch_was_there:${sessionId}`
