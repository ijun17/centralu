import type { NormalizedEvent, SessionInfo } from '@cc/protocol'
import type { ProjectLookupTexts, ProjectRegistry, SessionProjects } from '../../projects/port.js'
import type { LinkedSessions } from '../../adapters/contract.js'
import type { Store } from '../../dev-services/store.js'
import type { SessionTexts } from '../session-texts.js'
import { staleSessionHint } from '../stale-session-id.js'
import { readable } from '../session-reads.js'
import type { SessionCore } from '../session-core.js'

/**
 * What an Assistant's seat reaches of the sessions (#428): its sessions and store, and who owns whose work. The
 * sessions wire hands it over through this (`SessionsParts.seat`), so what a session reads of the others (session-reads.ts)
 * and the session a command acts on (`seatTarget`) stay functions over a narrow surface rather than methods that see the whole class.
 */
export type AssistantSeatHost = Pick<ProjectRegistry, 'projectTrusted'> & { readonly sessionTexts: SessionTexts } & { readonly projectLookupTexts: ProjectLookupTexts } & {
  /** Read when a tool runs, as every field here: what the manager holds is read now, never a copy kept from before */
  readonly store: Store
  readonly meta: SessionCore['meta']
  readonly projects: Pick<SessionProjects, 'listedProject'>
  /** The links to other machines, once the links exist (`SessionsDeps.late`), else null */
  linkedReader(): LinkedSessions | null
  emit(e: NormalizedEvent): void
}

/** The session an Assistant acts on (handoff_session, #694): one of this computer's in its view, or why not (itself, a linked machine's, unknown) */
export type SeatTarget = { ok: true; target: SessionInfo } | { ok: false; refused: { why: 'self' | 'remote' } | { why: 'unknown'; id: string; hint: string } }

export function seatTarget(host: AssistantSeatHost, assistantId: string, id: string): SeatTarget {
  if (id === assistantId) return { ok: false, refused: { why: 'self' } }
  if (host.linkedReader()?.machineOf(id)) return { ok: false, refused: { why: 'remote' } }
  const target = host.meta.get(id)
  if (!target || !readable(target)) return { ok: false, refused: { why: 'unknown', id, hint: staleSessionHint(host, id, readable, () => true, 'act') } }
  return { ok: true, target }
}
