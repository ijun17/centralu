import type { SessionAppWiring } from './port.js'
import type { SessionCore } from './session-core.js'
import { isAssistantOrCoordinator } from '@cc/protocol'
import type { SessionInfo } from '@cc/protocol'
import type { CreateSessionOpts } from '../adapters/contract.js'
import type { SessionAssistant } from './assistant/index.js'
import { assistantMemory } from './transcript-view.js'
import { freshStartKey } from './session-facts.js'
import type { SessionsModules } from './other-modules.js'

export type LaunchInputsHost = Pick<SessionCore, 'store'>

export type LaunchInputsOwn = {
  readonly apps: Pick<SessionAppWiring, 'isAppAgentSession'>
  readonly assistantSlot: Pick<SessionAssistant, 'proposals'>
}

export class LaunchInputs {
  constructor(
    private readonly host: LaunchInputsHost,
    private readonly own: () => LaunchInputsOwn,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
  ) {}

  settingFilesFor(
    m: Pick<SessionInfo, 'id' | 'kind' | 'projectId' | 'appId'>,
  ): Pick<CreateSessionOpts, 'projectTrusted' | 'noSettingFiles'> {
    if (isAssistantOrCoordinator(m.kind)) return { projectTrusted: false, noSettingFiles: true }
    if (m.projectId === null && this.own().apps.isAppAgentSession(m)) return { projectTrusted: false }
    return { projectTrusted: this.modules().projects.registry.projectTrusted(m.projectId) }
  }

  assistantSkills(): { name: string; content: string }[] {
    return this.own().assistantSlot.proposals.assistantSkills()
  }

  assistantMemory(sessionId: string): string {
    const start = this.host.store.settings.wholeNumberSetting(freshStartKey(sessionId))
    return start === null ? '' : assistantMemory(this.host.store.messages, sessionId, start + 1)
  }
}
