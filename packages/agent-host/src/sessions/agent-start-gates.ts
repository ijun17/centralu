import { isAssistantKind } from '@cc/protocol'
import { levelRefusal } from './levels.js'
import type { DelegationHost } from './delegation-host.js'
import { ASSISTANT_PLACE } from './start-agent-terms.js'

/**
 * What a child's start rests on in its caller, read once the person allowed it and again once its session exists, right before it is
 * given its task: the caller is still here, its project still registered and trusted, and its level lets it start a session (levels.ts),
 * which `auto` does not open. A child on a linked machine rests on the same, after its card and before each send to it (`RemoteAgents`),
 * where a caller with no project (`null`) has none registered.
 */
export function agentStartGateError(host: Pick<DelegationHost, 'meta' | 'store' | 'children' | 'uiPreferences' | 'trustGate' | 'startTexts'>, callerId: string, projectId: string | null): string | null {
  const caller = host.meta.get(callerId)
  if (!caller) return 'The session that asked is no longer here.'
  // One check on the caller's level, wherever the child would go: a session at the deepest level starts none (owner 12-05 Q1)
  const fact = levelRefusal(caller, host.uiPreferences())
  const held = fact && host.startTexts.levelHeld(fact)
  // The Assistant's place is no project (#853): nothing to be registered or trusted
  if (projectId === ASSISTANT_PLACE && isAssistantKind(caller.kind)) return held
  const now = host.store.projects.listProjects().find((p) => p.id === projectId)
  if (!now) return 'This session\'s project is no longer registered.'
  return host.trustGate(callerId, now.id, 'starting agents') ?? held
}
