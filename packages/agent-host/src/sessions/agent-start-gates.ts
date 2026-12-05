import { isAssistantKind } from '@cc/protocol'
import type { DelegationHost } from './delegation-host.js'
import { ASSISTANT_PLACE } from './start-agent-terms.js'

/**
 * What a child's start rests on in its caller, read before any card: the caller is still here, and its project still registered and trusted.
 * Its level is checked before this, once for every start (sessions-across.ts)
 */
export function agentStartGateError(host: Pick<DelegationHost, 'meta' | 'store' | 'trustGate' | 'startTexts'>, callerId: string, projectId: string | null): string | null {
  const caller = host.meta.get(callerId)
  if (!caller) return host.startTexts.askerGone
  // The Assistant's place is no project (#853): nothing to be registered or trusted
  if (projectId === ASSISTANT_PLACE && isAssistantKind(caller.kind)) return null
  const now = host.store.projects.listProjects().find((p) => p.id === projectId)
  if (!now) return host.startTexts.startProjectGone(false)
  return host.trustGate(callerId, now.id, 'starting agents')
}
