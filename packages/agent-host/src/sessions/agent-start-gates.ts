import type { SessionCore } from './session-core.js'
import type { StartTexts } from './start-facts.js'
import { ASSISTANT_PLACE } from './start-agent-terms.js'
import type { SessionsModules } from './other-modules.js'

export type AgentStartGateHost = Pick<SessionCore, 'meta' | 'store'> &
  { readonly startTexts: StartTexts }

export function agentStartGateError(host: AgentStartGateHost, modules: () => Pick<SessionsModules, 'projects'>, callerId: string, projectId: string | null): string | null {
  const caller = host.meta.get(callerId)
  if (!caller) return host.startTexts.askerGone
  if (projectId === ASSISTANT_PLACE && !caller.projectId) return null
  const now = host.store.projects.listProjects().find((p) => p.id === projectId)
  if (!now) return host.startTexts.startProjectGone(false)
  return modules().projects.registry.trustGate(callerId, now.id, 'starting agents')
}
