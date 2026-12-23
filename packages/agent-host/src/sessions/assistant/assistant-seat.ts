import type { SessionInfo } from '@cc/protocol'
import type { SessionTexts } from '../session-texts.js'
import { staleSessionHint } from '../stale-session-id.js'
import { readable } from '../session-reads.js'
import type { HostValues, SessionCore } from '../session-core.js'

export type AssistantSeatHost = Pick<SessionCore, 'meta' | 'store'> & Pick<HostValues, 'linkedReader'> & { readonly sessionTexts: SessionTexts }

export type SeatTarget = { ok: true; target: SessionInfo } | { ok: false; refused: { why: 'self' | 'remote' } | { why: 'unknown'; id: string; hint: string } }

export function seatTarget(host: AssistantSeatHost, assistantId: string, id: string): SeatTarget {
  if (id === assistantId) return { ok: false, refused: { why: 'self' } }
  if (host.linkedReader()?.machineOf(id)) return { ok: false, refused: { why: 'remote' } }
  const target = host.meta.get(id)
  if (!target || !readable(target)) return { ok: false, refused: { why: 'unknown', id, hint: staleSessionHint(host, id, readable, () => true, 'act') } }
  return { ok: true, target }
}
