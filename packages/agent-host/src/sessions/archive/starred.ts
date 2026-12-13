import { isAssistantKind, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import { refusedWith } from '../../kernel/rpc-error.js'
import type { SessionCore } from '../session-core.js'

export type StarHost = {
  sessionOf(sessionId: string): Readonly<SessionInfo>
  writeSession: SessionCore['writeSession']
  readonly store: { readonly sessions: { upsertSession(m: SessionInfo): void } }
  readonly emit: (e: NormalizedEvent) => void
}

export function star(host: StarHost, sessionId: string, on: boolean): void {
  const m = host.sessionOf(sessionId)
  if (isAssistantKind(m.kind)) throw refusedWith('The Assistant is never starred', { reason: 'assistant' })
  if ((m.starred ?? false) === on) return
  host.writeSession(m, { starred: on })
  host.store.sessions.upsertSession(m)
  host.emit({ type: 'session_starred', sessionId, starred: on })
}
