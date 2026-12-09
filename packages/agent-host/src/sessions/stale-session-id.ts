import { isAssistantKind } from '@cc/protocol'
import type { SessionInfo } from '@cc/protocol'
import type { Store } from '../dev-services/store.js'
import type { SessionTexts } from './session-texts.js'
import type { SessionCore } from './session-core.js'

/**
 * What to add to a "not a session" refusal for an id that is no live session (`StaleId`): the archived row, the live heir of a
 * handoff (`HandoffMarkers.liveHeir`) and live sessions of its project with its name, so the caller can retry at once; nothing is done to one
 */
export function staleSessionHint(
  host: { store: Store; meta: SessionCore['meta']; sessionTexts: Pick<SessionTexts, 'staleId'> },
  id: string,
  /** The sessions this caller may name: the ones its tools would accept */
  visible: (s: SessionInfo) => boolean,
  /**
   * The archived ids the caller may be told of: every one for the Assistant, which lists the archive anyway; else those its seat's read rule
   * reads (#2594), so an archived session out of its view is refused as a missing one, its name never said
   */
  readsArchived: (id: string) => boolean,
  doing: 'send' | 'read' | 'act' = 'act',
): string {
  // A live session that is out of this caller's view is not a stale id: say nothing that would tell it more
  if (host.meta.has(id)) return ''
  const live = [...host.meta.values()].filter((s) => !isAssistantKind(s.kind) && visible(s))
  // An id out of the caller's view is answered as one nobody had: neither its archived row nor the heir that took over from it
  if (!readsArchived(id)) return ''
  const trashed = host.store.trash.trashedSession(id)
  const heirId = host.store.handoffs.liveHeir(id, (h) => {
    const s = host.meta.get(h)
    return !!s && !isAssistantKind(s.kind) && visible(s)
  })
  const heir = heirId ? host.meta.get(heirId) : undefined
  // Not in the archive and no heir: nothing is known of the id, so nothing is added
  if (!trashed && !heir) return ''
  const named = trashed ? live.filter((s) => s.name === trashed.session.name && s.projectId === trashed.record.projectId && s !== heir) : []
  const id_ = (s: SessionInfo) => ({ name: s.name, id: s.id })
  return host.sessionTexts.staleId({ doing, trashed: trashed?.session.name ?? null, heir: heir ? id_(heir) : null, named: named.map(id_) })
}
