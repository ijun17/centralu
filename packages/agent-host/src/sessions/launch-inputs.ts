import type { SessionAppWiring } from './session-app-wiring.js'
import type { SessionCore } from './session-core.js'
import { isAssistantOrCoordinator } from '@cc/protocol'
import type { SessionInfo } from '@cc/protocol'
import type { CreateSessionOpts } from '../adapters/contract.js'
import type { SessionAssistant } from './assistant/index.js'
import { assistantMemory } from './transcript-view.js'
import type { SessionsModules } from './other-modules.js'

/**
 * What the launch inputs reach of the sessions (#1143), typed as the sessions wire declares each member. The sessions wire
 * builds it with getters for its fields (`SessionsModule.parts`), so each is read when used, never kept.
 */
export type LaunchInputsHost = Pick<SessionCore, 'store'> &
  { readonly apps: Pick<SessionAppWiring, 'isAppAgentSession'> } & {
    /** The Assistant's approved skills (#71), read for its prompt */
    readonly proposals: Pick<SessionAssistant['proposals'], 'assistantSkills'>
  }

/** What a session's process is launched with beyond its own settings: the setting files it may read, and the Assistant's memory and skills */
export class LaunchInputs {
  constructor(
    private readonly host: LaunchInputsHost,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
  ) {}

  /**
   * The settings files reachable from this session (M4 decision 3, #92, #152), decided by **what the session is**; creating and
   * waking go through this one place. The Assistant (and a session an older build kept as a coordinator, `isAssistantOrCoordinator`) gets no files at all: it has no project and its
   * folder (assistantHome) is one a worker can write to, so an instruction arriving through a file is a privilege-escalation
   * path. An agent a user-folder app asked for (D-1) gets only the person's own settings (below); an agent a project app asked
   * for follows that project's trust as a worker does (#152). **Not split by whether the session has Centralu tools:** the
   * worktree manager (#69) also receives them, so splitting on that left it reading neither CLAUDE.md nor the user's own
   * ~/.claude (global bypass).
   */
  settingFilesFor(
    m: Pick<SessionInfo, 'id' | 'kind' | 'projectId' | 'appId'>,
  ): Pick<CreateSessionOpts, 'projectTrusted' | 'noSettingFiles'> {
    if (isAssistantOrCoordinator(m.kind)) return { projectTrusted: false, noSettingFiles: true }
    /*
     * Agent a user-folder app asked for (M4 D-1): receives only the person's own settings (~/.claude, ~/.codex), not files from
     * the folder. Its text was written by the app, not the person, and its slot is the Assistant's
     * empty folder (assistantHome), which a worker can write to: if it received the CLAUDE.md and settings placed there, an
     * agent running on the app's text would take instructions someone else wrote as if they carried authority: this folder
     * belongs to neither the app nor the person. But no files at all (as for the Assistant) would leave the person's
     * own rules for every agent (approvals, deny lists) missing only for agents the app asked for, the one place it would get
     * looser without the person knowing. A project app's version follows that project's trust like a worker (below): that
     * session runs inside the project, and the person already decided through trust whether it gets the project's settings.
     */
    if (m.projectId === null && this.host.apps.isAppAgentSession(m)) return { projectTrusted: false }
    return { projectTrusted: this.modules().projects.registry.projectTrusted(m.projectId) }
  }

  /** The approved skills, for the Assistant's role text (AssistantProposals.assistantSkills) */
  assistantSkills(): { name: string; content: string }[] {
    return this.host.proposals.assistantSkills()
  }

  /** A summary of the Assistant's past conversation for its next system prompt (transcript-view.ts) */
  assistantMemory(sessionId: string): string {
    return assistantMemory(this.host.store.messages, sessionId)
  }
}
