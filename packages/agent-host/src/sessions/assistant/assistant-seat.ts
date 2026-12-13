import type { SessionInfo } from '@cc/protocol'
import type { ProjectRegistry, SessionProjects } from '../../projects/port.js'
import type { LinkedSessions } from '../../kernel/linked-sessions.js'
import type { Store } from '../../dev-services/store.js'
import type { SessionTexts } from '../session-texts.js'
import { staleSessionHint } from '../stale-session-id.js'
import { readable } from '../session-reads.js'
import type { SessionCore } from '../session-core.js'

export type AssistantSeatHost = Pick<ProjectRegistry, 'projectTrusted'> & { readonly sessionTexts: SessionTexts } & {
  readonly store: Store
  readonly meta: SessionCore['meta']
  readonly projects: Pick<SessionProjects, 'listedProject'>
  linkedReader(): LinkedSessions | null
}

export type SeatTarget = { ok: true; target: SessionInfo } | { ok: false; refused: { why: 'self' | 'remote' } | { why: 'unknown'; id: string; hint: string } }

export function seatTarget(host: AssistantSeatHost, assistantId: string, id: string): SeatTarget {
  if (id === assistantId) return { ok: false, refused: { why: 'self' } }
  if (host.linkedReader()?.machineOf(id)) return { ok: false, refused: { why: 'remote' } }
  const target = host.meta.get(id)
  if (!target || !readable(target)) return { ok: false, refused: { why: 'unknown', id, hint: staleSessionHint(host, id, readable, () => true, 'act') } }
  return { ok: true, target }
}
