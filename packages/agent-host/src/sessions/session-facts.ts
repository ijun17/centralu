import type { SessionKind } from '@cc/protocol'
import { RESERVED_APP_IDS } from '@cc/protocol'

/** What tells a session apart from an ordinary one: its kind, project, creating app (#81) and whether it builds that app */
export type SessionFacts = {
  kind: SessionKind
  projectId: string | null
  appId: string | null
  builder: boolean
}

/** An agent session an external app asked for (M4 D-1): a worker the app owns that is not its builder; a reserved app id is never an external app (#372) */
export function isAppAgent(f: Pick<SessionFacts, 'kind' | 'appId' | 'builder'>): boolean {
  return !!f.appId && f.kind === 'worker' && !RESERVED_APP_IDS.includes(f.appId) && !f.builder
}

/**
 * An ordinary project worker (#2162): neither a builder nor an app's agent, the one answer for who ask_project and a machine's
 * ask may reach (#320). An app's agent is never one: reading the project's conversations would carry them out to an app that
 * was never given them (M4 D-1, `appsFor`). A row alone knows a builder by its app id (`newEntry`)
 */
export function isOrdinary(f: { kind: unknown; builder?: boolean } & Pick<SessionFacts, 'projectId' | 'appId'>): boolean {
  const appOwned = !!f.appId && !RESERVED_APP_IDS.includes(f.appId)
  return f.kind === 'worker' && !!f.projectId && !appOwned && f.builder !== true
}

/** What decides a session's code intelligence (#686): whether it is a child, and the caller's choice for it */
export type CodeIntelligenceFacts = Pick<SessionFacts, 'kind' | 'appId' | 'builder'> & {
  askedBy: string | null
  forkedFrom: string | null
  lsp?: boolean
}

function isChildSession(f: CodeIntelligenceFacts): boolean {
  return !!f.askedBy || !!f.forkedFrom || isAppAgent(f)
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
