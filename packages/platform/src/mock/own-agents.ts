import type { AgentCheckStep, OwnAgent, ToolStatus } from '@cc/protocol/client'
import type { HostCalls } from '../ports/index.js'
import type { Emit } from './event-bus.js'

export class OwnAgentsMock {
  agents: OwnAgent[] = []
  missing: Record<string, string> = {}
  checked: AgentCheckStep[] = [{ what: 'Starts and answers', how: 'works' }, { what: 'Asks you a question', how: 'none' }]

  constructor(
    private readonly emit: Emit,
    private readonly run: (own: Omit<ToolStatus, 'setup'>[]) => void,
  ) {}

  readonly ownAgents: HostCalls['ownAgents'] = {
    list: async () => ({ agents: this.agents.map((a) => ({ ...a, missing: this.missing[a.id] ?? null })), checkProgram: 'centralu check-agent' }),
    add: async ({ name, command }) => this.keep([...this.agents, { id: `own-${String(this.agents.length + 1).padStart(8, '0')}`, name, command }]),
    change: async (agent) => this.keep(this.agents.map((a) => (a.id === agent.id ? agent : a))),
    remove: async ({ agentId }) => this.keep(this.agents.filter((a) => a.id !== agentId)),
    check: async () => this.checked,
  }

  keep(agents: OwnAgent[]): void {
    this.agents = agents
    this.run(agents.map((a) => ({ name: a.id, label: a.name, mark: a.name.slice(0, 1).toUpperCase(), install: '', login: '', deletesConversation: false, own: true as const, installed: !this.missing[a.id], loggedIn: !this.missing[a.id], detail: this.missing[a.id] ?? '' })))
    this.emit({ type: 'agents_changed' })
  }
}
