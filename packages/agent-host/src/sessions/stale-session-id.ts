import { isAssistantKind } from '@cc/protocol'
import type { SessionInfo } from '@cc/protocol'
import type { Store } from '../dev-services/store.js'
import type { SessionTexts } from './session-texts.js'
import type { SessionCore } from './session-core.js'

export function staleSessionHint(
  host: { store: Store; meta: SessionCore['meta']; sessionTexts: Pick<SessionTexts, 'staleId'> },
  id: string,
  visible: (s: SessionInfo) => boolean,
  readsArchived: (id: string) => boolean,
  doing: 'send' | 'read' | 'act' = 'act',
): string {
  if (host.meta.has(id)) return ''
  const live = [...host.meta.values()].filter((s) => !isAssistantKind(s.kind) && visible(s))
  if (!readsArchived(id)) return ''
  const trashed = host.store.trash.trashedSession(id)
  const heirId = host.store.handoffs.liveHeir(id, (h) => {
    const s = host.meta.get(h)
    return !!s && !isAssistantKind(s.kind) && visible(s)
  })
  const heir = heirId ? host.meta.get(heirId) : undefined
  if (!trashed && !heir) return ''
  const named = trashed ? live.filter((s) => s.name === trashed.session.name && s.projectId === trashed.record.projectId && s !== heir) : []
  const id_ = (s: SessionInfo) => ({ name: s.name, id: s.id })
  return host.sessionTexts.staleId({ doing, trashed: trashed?.session.name ?? null, heir: heir ? id_(heir) : null, named: named.map(id_) })
}
