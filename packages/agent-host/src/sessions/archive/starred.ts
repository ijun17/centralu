import { STARRED_REFUSAL, isAssistantKind, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import { refusedReason, refusedWith } from '../../kernel/rpc-error.js'

/**
 * The person's star keeps a session out of the archive until it is taken off (design §6 "별"): what every archive that meets one throws. A refusal
 * with the word `starred` (`data.reason`), so a hub reads the fact from a machine's answer and words it itself (W24), never the machine's text
 */
export class Starred extends Error {
  readonly code = 'refused' as const
  readonly data = { reason: 'starred' }
  constructor() {
    super(STARRED_REFUSAL)
  }
}

/** Whether an archive was refused by the person's star: here, or on a linked machine (its answer's `data.reason`) */
export const isStarred = (err: unknown): boolean => err instanceof Starred || refusedReason(err) === 'starred'

/** What a star is set through: the session's record, its row in the store, and the event every window reads */
export type StarHost = {
  sessionOf(sessionId: string): SessionInfo
  readonly store: { readonly sessions: { upsertSession(m: SessionInfo): void } }
  emit(e: NormalizedEvent): void
}

/** The person's star on a session (#2633, docs/agent-host/tool-profiles.md "Stars"); the same twice changes nothing */
export function star(host: StarHost, sessionId: string, on: boolean): void {
  const m = host.sessionOf(sessionId)
  // The Assistant is one, and never archived: a star would mark nothing
  if (isAssistantKind(m.kind)) throw refusedWith('The Assistant is never starred', { reason: 'assistant' })
  if ((m.starred ?? false) === on) return
  m.starred = on
  host.store.sessions.upsertSession(m)
  host.emit({ type: 'session_starred', sessionId, starred: on })
}
