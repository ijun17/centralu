import type { SessionCore } from '../session-core.js'
import type { SessionsModules } from '../other-modules.js'
import type { AgentStarted, AgentStartFlow } from './start-agent-flow.js'

export type StartForPersonDeps = {
  readonly flow: AgentStartFlow
  readonly adapters: SessionCore['adapters']
  readonly modules: () => Pick<SessionsModules, 'projects'>
}

export async function startForPerson({ flow, adapters, modules }: StartForPersonDeps, projectId: string, task: string): Promise<AgentStarted> {
  const { registry } = modules().projects
  registry.requireTrusted(projectId, 'starting agents')
  const settings = flow.settingsOf(projectId)
  const tool = settings.defaultTool ?? [...adapters.keys()][0] ?? ''
  return flow.start({
    caller: { tool, siblings: [], assistant: false },
    asked: { task },
    settings,
    seat: { ready: async () => ({ session: { projectId, cwd: registry.cwdOf(projectId) } }) },
  })
}
