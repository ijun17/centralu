import { isAssistantKind } from '@cc/protocol'
import { levelRefusal } from './levels.js'
import type { DelegationHost } from './delegation-host.js'
import { ASSISTANT_PLACE } from './start-agent-terms.js'

/**
 * What a child's start rests on in its caller, read once the person allowed it and again once its session exists, right before
 * its delegation is registered: the caller is still here, its project still registered and trusted, and the new session's level is
 * allowed (levels.ts), which `auto` does not open. A child on a linked machine rests on the same, after its card and
 * before each send to it (`RemoteAgents`), where a caller with no project (`null`) has none registered.
 */
export function agentStartGateError(host: Pick<DelegationHost, 'meta' | 'store' | 'children' | 'uiPreferences' | 'trustGate' | 'startTexts'>, callerId: string, projectId: string | null): string | null {
  const caller = host.meta.get(callerId)
  const held = () => {
    const fact = levelRefusal(caller, host.uiPreferences())
    return fact && host.startTexts.levelHeld(fact)
  }
  if (!caller) return 'The session that asked is no longer here.'
  // The Assistant's place is no project (#853): nothing to be registered or trusted
  if (projectId === ASSISTANT_PLACE && isAssistantKind(caller.kind)) return held()
  const now = host.store.projects.listProjects().find((p) => p.id === projectId)
  if (!now) return 'This session\'s project is no longer registered.'
  // A child in another project is at its level 1 there (design §6): only a start in the caller's own project is held by its level
  return host.trustGate(callerId, now.id, 'starting agents') ?? (now.id === caller.projectId ? held() : null)
}
