import type { ProjectRegistry } from '../projects/project-registry.js'
import type { SessionCore } from './session-core.js'
import type { StartTexts } from './start-facts.js'
import { ASSISTANT_PLACE } from './start-agent-terms.js'

/** What the gate reads of the session manager */
export type AgentStartGateHost = Pick<SessionCore, 'meta' | 'store'> &
  Pick<ProjectRegistry, 'trustGate'> &
  { readonly startTexts: StartTexts }

/**
 * What a child's start rests on in its caller, read before any card: the caller is still here, and its project still registered and trusted.
 * Its level is checked before this, once for every start (sessions-across.ts)
 */
export function agentStartGateError(host: AgentStartGateHost, callerId: string, projectId: string | null): string | null {
  const caller = host.meta.get(callerId)
  if (!caller) return host.startTexts.askerGone
  // The place of a caller outside any project is no project (#853): nothing to be registered or trusted
  if (projectId === ASSISTANT_PLACE && !caller.projectId) return null
  const now = host.store.projects.listProjects().find((p) => p.id === projectId)
  if (!now) return host.startTexts.startProjectGone(false)
  return host.trustGate(callerId, now.id, 'starting agents')
}
