import type { AppsDeps } from '../apps/port.js'
import type { MachinesDeps } from '../machines/port.js'
import type { MailDeps } from '../mail/port.js'
import type { PreferencesDeps } from '../preferences/port.js'
import type { ProjectsDeps } from '../projects/port.js'
import type { UpdatesDeps } from '../updates/port.js'
import type { MachineInfo } from '@cc/protocol'
import type { HostApps } from '../apps/port.js'
import type { HostMachines } from '../machines/port.js'
import type { MailPort, SessionMail } from '../mail/port.js'
import type { HostPreferences, UiPreferenceStore } from '../preferences/port.js'
import type { ProjectCreation, TrustFlow } from '../projects/port.js'
import type { HostUpdates } from '../updates/port.js'
import type { HostUsage } from '../usage/port.js'
import type { SessionArchive } from './archive/index.js'
import type { SessionAssistant } from './assistant/index.js'
import type { SessionCards } from './cards/index.js'
import type { SessionHandoff } from './handoff/index.js'
import type { LevelsAllowed } from './levels.js'
import type { SessionCore } from './session-core.js'

/** The module ports and the mail port the MCP module's tools call, as the sessions read them (`SessionsDeps.modules`) */
export type ToolsModules = {
  mailPort: () => MailPort | null
  readonly mail: Pick<SessionMail, 'bodyRefusal'>
  readonly appsModule: HostApps
  readonly machines: HostMachines
  readonly preferences: Pick<HostPreferences, 'adoptOpenedSettings' | 'flow'>
  readonly updates: Pick<HostUpdates, 'asked' | 'recordUpdateCut' | 'stoppedAtUpdate' | 'UpdateResumeLists'>
  readonly usage: Pick<HostUsage, 'historyFor' | 'addRow' | 'tokensOf'>
  readonly proposals: SessionAssistant['proposals']
  machineList(): MachineInfo[]
  readonly handoffs: Pick<SessionHandoff, 'handoffSession'>
  readonly projectCreation: Pick<ProjectCreation, 'createProjectWhere' | 'addFolderWhere'>
  readonly trust: TrustFlow
  readonly archiveCommands: SessionArchive['trashFlow']
  readonly housekeeping: SessionArchive['housekeepingFlow']
}

/** What the MCP module is handed: the module ports its tools call, the cards and the rows it reads, and the person's level setting */
export type ToolsHost = ToolsModules &
  Pick<SessionCore, 'meta'> &
  Pick<UiPreferenceStore, 'uiPreferences'> & { readonly levelsAllowed: LevelsAllowed; readonly hostCards: Pick<SessionCards['hostCards'], 'watchRaised'>; notice(sessionId: string, text: string): void }

/** Every module's host at once: what the sessions' parts give */
type HostsSource = ProjectsDeps['host'] & PreferencesDeps['host'] & UpdatesDeps['host'] & MachinesDeps['host'] & AppsDeps['host'] & MailDeps['host'] & ToolsHost

/**
 * What each module built over the sessions is handed (docs/architecture.md §2), and the MCP module: only the members its own host type
 * names, each read from the sessions' parts when used (a text, the store and the tables as they are). A module reaches another module
 * through the port the assembly hands it, never through these
 */
export type ModuleHosts = {
  readonly projects: ProjectsDeps['host']
  readonly preferences: PreferencesDeps['host']
  readonly updates: UpdatesDeps['host']
  readonly machines: MachinesDeps['host']
  readonly apps: AppsDeps['host']
  readonly mail: MailDeps['host']
  readonly tools: ToolsHost
}

export function moduleHosts(parts: HostsSource): ModuleHosts {
  return {
    projects: {
      appNamesMoved: (...a) => parts.appNamesMoved(...a),
      appSessionMoved: (...a) => parts.appSessionMoved(...a),
      get appsHub() {
        return parts.appsHub
      },
      askChange: (...a) => parts.askChange(...a),
      creationTexts: parts.creationTexts,
      emit: (...a) => parts.emit(...a),
      firstTool: (...a) => parts.firstTool(...a),
      forgetProjectApps: (...a) => parts.forgetProjectApps(...a),
      get hostCards() {
        return parts.hostCards
      },
      levelsAllowed: (...a) => parts.levelsAllowed(...a),
      get linkedReader() {
        return parts.linkedReader
      },
      get merges() {
        return parts.merges
      },
      meta: parts.meta,
      onEvent: (...a) => parts.onEvent(...a),
      refreshLaunchSettings: (...a) => parts.refreshLaunchSettings(...a),
      registryTexts: parts.registryTexts,
      store: parts.store,
      trashWithProject: (...a) => parts.trashWithProject(...a),
      trustTexts: parts.trustTexts,
      userAppFolders: (...a) => parts.userAppFolders(...a),
      window: (...a) => parts.window(...a),
      worktreeRoot: parts.worktreeRoot,
      writeSession: (...a) => parts.writeSession(...a),
    },
    preferences: {
      get appsHub() {
        return parts.appsHub
      },
      askChange: (...a) => parts.askChange(...a),
      emit: (...a) => parts.emit(...a),
      levelsAllowed: (...a) => parts.levelsAllowed(...a),
      preferencesTexts: parts.preferencesTexts,
      store: parts.store,
      get turnContinue() {
        return parts.turnContinue
      },
      window: (...a) => parts.window(...a),
    },
    updates: {
      get apps() {
        return parts.apps
      },
      get hostCards() {
        return parts.hostCards
      },
      meta: parts.meta,
      updatesTexts: parts.updatesTexts,
    },
    machines: {
      askChange: (...a) => parts.askChange(...a),
      machineTexts: parts.machineTexts,
      notice: (...a) => parts.notice(...a),
    },
    apps: {
      adapters: parts.adapters,
      appCheckTexts: parts.appCheckTexts,
      appUpkeepTexts: parts.appUpkeepTexts,
      get appsHub() {
        return parts.appsHub
      },
      archive: (...a) => parts.archive(...a),
      archiveTexts: parts.archiveTexts,
      askChange: (...a) => parts.askChange(...a),
      createSession: (...a) => parts.createSession(...a),
      isAppAgentSession: (...a) => parts.isAppAgentSession(...a),
      listSessions: (...a) => parts.listSessions(...a),
      meta: parts.meta,
      nameOf: (...a) => parts.nameOf(...a),
      rename: (...a) => parts.rename(...a),
      store: parts.store,
      window: (...a) => parts.window(...a),
    },
    mail: {
      adapters: parts.adapters,
      get closing() {
        return parts.closing
      },
      get events() {
        return parts.events
      },
      handles: parts.handles,
      joinsRunningTurn: (...a) => parts.joinsRunningTurn(...a),
      linkedChild: (...a) => parts.linkedChild(...a),
      mailSessionTexts: parts.mailSessionTexts,
      meta: parts.meta,
      get selfCompaction() {
        return parts.selfCompaction
      },
      get tools() {
        return parts.tools
      },
    },
    tools: {
      get appsModule() {
        return parts.appsModule
      },
      get archiveCommands() {
        return parts.archiveCommands
      },
      get handoffs() {
        return parts.handoffs
      },
      get hostCards() {
        return parts.hostCards
      },
      get housekeeping() {
        return parts.housekeeping
      },
      levelsAllowed: (...a) => parts.levelsAllowed(...a),
      machineList: (...a) => parts.machineList(...a),
      get machines() {
        return parts.machines
      },
      get mail() {
        return parts.mail
      },
      mailPort: (...a) => parts.mailPort(...a),
      meta: parts.meta,
      notice: (...a) => parts.notice(...a),
      get preferences() {
        return parts.preferences
      },
      get projectCreation() {
        return parts.projectCreation
      },
      get proposals() {
        return parts.proposals
      },
      get trust() {
        return parts.trust
      },
      uiPreferences: (...a) => parts.uiPreferences(...a),
      get updates() {
        return parts.updates
      },
      get usage() {
        return parts.usage
      },
    },
  }
}
