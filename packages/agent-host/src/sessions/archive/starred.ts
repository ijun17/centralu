import { isAssistantKind } from '@cc/protocol'
import { refusedWith } from '../../kernel/rpc-error.js'
import type { SessionCore, SessionTable } from '../session-core.js'

export type StarHost = Pick<SessionCore, 'emit' | 'store' | 'writeSession'> & Pick<SessionTable, 'sessionOf'>

export function star(host: StarHost, sessionId: string, on: boolean): void {
  const m = host.sessionOf(sessionId)
  if (isAssistantKind(m.kind)) throw refusedWith('The Assistant is never starred', { reason: 'assistant' })
  if ((m.starred ?? false) === on) return
  host.writeSession(m, { starred: on })
  host.store.sessions.upsertSession(m)
  host.emit({ type: 'session_starred', sessionId, starred: on })
}
