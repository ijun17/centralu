import { randomUUID } from 'node:crypto'
import { SessionInfo, type ToolName } from '@cc/protocol'
import type { Store } from '../dev-services/store.js'
import { assistantHome } from '../data-dir.js'

export function plantOldCoordinator(
  store: Store,
  o: {
    name: string
    memberSessionIds: string[]
    roleAppend: string
    tool: ToolName
    appId?: string | null
    externalId?: string | null
  },
): string {
  const id = randomUUID()
  store.sessions.upsertSession(
    SessionInfo.parse({
      id,
      projectId: null,
      kind: 'coordinator',
      tool: o.tool,
      externalId: o.externalId ?? null,
      name: o.name,
      autoNamed: false,
      state: 'idle',
      createdAt: Date.now(),
      live: false,
      scopeSessionIds: o.memberSessionIds,
      roleAppend: o.roleAppend,
      appId: o.appId ?? null,
    }),
  )
  store.sessions.setSessionCwd(id, assistantHome())
  return id
}
