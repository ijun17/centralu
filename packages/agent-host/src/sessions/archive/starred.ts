import { isAssistantKind, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import { refusedWith } from '../../kernel/rpc-error.js'
import type { SessionCore } from '../session-core.js'

/** What a star is set through: the session's record, its row in the store, and the event every window reads */
export type StarHost = {
  sessionOf(sessionId: string): Readonly<SessionInfo>
  writeSession: SessionCore['writeSession']
  readonly store: { readonly sessions: { upsertSession(m: SessionInfo): void } }
  readonly emit: (e: NormalizedEvent) => void
}

/** The person's star on a session (#2633, docs/agent-host/tool-profiles.md "Stars"); the same twice changes nothing */
export function star(host: StarHost, sessionId: string, on: boolean): void {
  const m = host.sessionOf(sessionId)
  // The Assistant is one, and never archived: a star would mark nothing
  if (isAssistantKind(m.kind)) throw refusedWith('The Assistant is never starred', { reason: 'assistant' })
  if ((m.starred ?? false) === on) return
  host.writeSession(m, { starred: on })
  host.store.sessions.upsertSession(m)
  host.emit({ type: 'session_starred', sessionId, starred: on })
}
