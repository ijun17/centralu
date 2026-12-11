import type { SessionInfo, ToolName } from '@cc/protocol/client'
import type { AgentPort } from '../ports/index.js'
import type { MockClock } from './clock.js'
import { mockSessionInfo } from './session-info.js'
import type { SessionStore } from './session-store.js'
import type { ToolsMock } from './tools.js'

/** The Assistant seat: its tool (#63) and the session behind it */
export class AssistantMock {
  /** Chosen on the intro screen (#63); the host keeps it in app_settings */
  private savedAssistantTool: ToolName | null = null
  get assistantTool(): ToolName {
    return this.savedAssistantTool ?? this.toolsMock.firstRegisteredTool()
  }
  set assistantTool(tool: ToolName) {
    this.savedAssistantTool = tool
  }
  readonly agents: Pick<AgentPort, 'assistant' | 'assistantPeek' | 'configureAssistant'> = {
    // As the host: made on the spot if missing
    assistant: async () => [...this.store.sessions.values()].find((x) => x.projectId === null) ?? this.make({ tool: this.assistantTool }),
    // As the host (#63): opening the screen only asks; `assistant()` creates it at the first question
    assistantPeek: async () => [...this.store.sessions.values()].find((x) => x.projectId === null) ?? null,
    configureAssistant: async (tool: ToolName) => {
      this.assistantTool = tool
    },
  }

  /** A new Assistant session with these settings (a handoff or reset keeps the one before's, #2783, #2784), stored */
  make(settings: Partial<Pick<SessionInfo, 'tool' | 'model' | 'effort' | 'verbosity' | 'serviceTier' | 'permissionPreset'>>): SessionInfo {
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
    private readonly toolsMock: ToolsMock,
  ) {}
}
