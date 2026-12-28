import type { SessionInfo, ToolName } from '@cc/protocol/client'
import type { HostCalls } from '../ports/index.js'
import type { MockClock } from './clock.js'
import { mockSessionInfo } from './session-info.js'
import type { SessionStore } from './session-store.js'
import type { ProjectStore } from './project-store.js'
import { mockError } from './mock-error.js'

export class AssistantMock {
  private savedAssistantTool: ToolName | null = null
  get assistantTool(): ToolName {
    const tool = this.savedAssistantTool ?? this.projectStore.lastPicked
    if (!tool) throw mockError('No agent is picked yet')
    return tool
  }
  set assistantTool(tool: ToolName) {
    this.savedAssistantTool = tool
  }
  readonly assistant: Pick<HostCalls['assistant'], 'get' | 'peek' | 'configure'> = {
    get: async () => [...this.store.sessions.values()].find((x) => x.projectId === null) ?? this.make({ tool: this.assistantTool }),
    peek: async () => [...this.store.sessions.values()].find((x) => x.projectId === null) ?? null,
    configure: async ({ tool }) => {
      this.assistantTool = tool
    },
  }

  make(settings: Partial<Pick<SessionInfo, 'tool' | 'model' | 'effort' | 'verbosity' | 'serviceTier'>>): SessionInfo {
    const id = `orc-${this.clock.next()}`
    const info = mockSessionInfo({
      tool: this.assistantTool,
      ...settings,
      id,
      projectId: null,
      kind: 'assistant',
      externalId: null,
      name: 'Assistant',
      createdAt: this.clock.now(),
    })
    this.store.sessions.set(id, info)
    return info
  }

  constructor(
    private readonly clock: MockClock,
    private readonly store: SessionStore,
    private readonly projectStore: ProjectStore,
  ) {}
}
