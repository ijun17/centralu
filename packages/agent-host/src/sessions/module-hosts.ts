import type { AppsDeps } from '../apps/port.js'
import type { MachinesDeps } from '../machines/port.js'
import type { MailDeps } from '../mail/port.js'
import type { PreferencesDeps } from '../preferences/port.js'
import type { ProjectsDeps } from '../projects/port.js'
import type { UpdatesDeps } from '../updates/port.js'
import type { MachineInfo } from '@cc/protocol'
import type { SessionArchive } from './archive/index.js'
import type { SessionAssistant } from './assistant/index.js'
import type { SessionCards } from './cards/index.js'
import type { SessionHandoff } from './handoff/index.js'
import type { LevelsAllowed } from './levels.js'
import type { SessionCore } from './session-core.js'

/**
 * What the MCP module's tools reach of the sessions (design §10): who a session is, the levels, the cards, the linked machines'
 * list, and the Assistant's commands. The module ports its tools call come from the assembly, not from here
 */
export type ToolsHost = Pick<SessionCore, 'meta'> & {
  readonly levelsAllowed: LevelsAllowed
  readonly hostCards: Pick<SessionCards['hostCards'], 'watchRaised'>
  machineList(): MachineInfo[]
  readonly proposals: SessionAssistant['proposals']
  readonly handoffs: Pick<SessionHandoff, 'handoffSession'>
  readonly archiveCommands: SessionArchive['trashFlow']
  readonly housekeeping: SessionArchive['housekeepingFlow']
}

type EveryHost = ProjectsDeps['host'] & PreferencesDeps['host'] & UpdatesDeps['host'] & MachinesDeps['host'] & AppsDeps['host'] & MailDeps['host'] & ToolsHost

/** Each module's words, as the assembly hands them (tools/host-texts.ts `HOST_TEXTS.modules`): they never pass through the sessions' parts */
export type ModuleTexts = Pick<EveryHost, 'creationTexts' | 'registryTexts' | 'trustTexts' | 'preferencesTexts' | 'updatesTexts' | 'machineTexts' | 'appCheckTexts' | 'appUpkeepTexts' | 'mailSessionTexts' | 'archiveTexts'>

/** What the hosts below are read from of the sessions: the sessions' members each module's host names */
export type ModuleHostsSource = Omit<EveryHost, keyof ModuleTexts>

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

export function moduleHosts(source: ModuleHostsSource, texts: ModuleTexts): ModuleHosts {
  return {
    projects: {
      appNamesMoved: (...a) => source.appNamesMoved(...a),
      appSessionMoved: (...a) => source.appSessionMoved(...a),
      get appsHub() {
        return source.appsHub
      },
      askChange: (...a) => source.askChange(...a),
      creationTexts: texts.creationTexts,
      emit: (...a) => source.emit(...a),
      firstTool: (...a) => source.firstTool(...a),
      forgetProjectApps: (...a) => source.forgetProjectApps(...a),
      get hostCards() {
        return source.hostCards
      },
      levelsAllowed: (...a) => source.levelsAllowed(...a),
      get linkedReader() {
        return source.linkedReader
      },
      get merges() {
        return source.merges
      },
      meta: source.meta,
      onEvent: (...a) => source.onEvent(...a),
      refreshLaunchSettings: (...a) => source.refreshLaunchSettings(...a),
      registryTexts: texts.registryTexts,
      store: source.store,
      trashWithProject: (...a) => source.trashWithProject(...a),
      trustTexts: texts.trustTexts,
      userAppFolders: (...a) => source.userAppFolders(...a),
      window: (...a) => source.window(...a),
      worktreeRoot: source.worktreeRoot,
      writeSession: (...a) => source.writeSession(...a),
    },
    preferences: {
      get appsHub() {
        return source.appsHub
      },
      askChange: (...a) => source.askChange(...a),
      emit: (...a) => source.emit(...a),
      levelsAllowed: (...a) => source.levelsAllowed(...a),
      preferencesTexts: texts.preferencesTexts,
      store: source.store,
      get turnContinue() {
        return source.turnContinue
      },
      window: (...a) => source.window(...a),
    },
    updates: {
      get apps() {
        return source.apps
      },
      get hostCards() {
        return source.hostCards
      },
      meta: source.meta,
      updatesTexts: texts.updatesTexts,
    },
    machines: {
      askChange: (...a) => source.askChange(...a),
      machineTexts: texts.machineTexts,
    },
    apps: {
      adapters: source.adapters,
      appCheckTexts: texts.appCheckTexts,
      appUpkeepTexts: texts.appUpkeepTexts,
      get appsHub() {
        return source.appsHub
      },
      archive: (...a) => source.archive(...a),
      archiveTexts: texts.archiveTexts,
      askChange: (...a) => source.askChange(...a),
      createSession: (...a) => source.createSession(...a),
      isAppAgentSession: (...a) => source.isAppAgentSession(...a),
      listSessions: (...a) => source.listSessions(...a),
      meta: source.meta,
      nameOf: (...a) => source.nameOf(...a),
      rename: (...a) => source.rename(...a),
      store: source.store,
      window: (...a) => source.window(...a),
    },
    mail: {
      adapters: source.adapters,
      get closing() {
        return source.closing
      },
      get events() {
        return source.events
      },
      handles: source.handles,
      joinsRunningTurn: (...a) => source.joinsRunningTurn(...a),
      linkedChild: (...a) => source.linkedChild(...a),
      mailSessionTexts: texts.mailSessionTexts,
      meta: source.meta,
      get selfCompaction() {
        return source.selfCompaction
      },
      get tools() {
        return source.tools
      },
    },
    tools: {
      get archiveCommands() {
        return source.archiveCommands
      },
      get handoffs() {
        return source.handoffs
      },
      get hostCards() {
        return source.hostCards
      },
      get housekeeping() {
        return source.housekeeping
      },
      levelsAllowed: (...a) => source.levelsAllowed(...a),
      machineList: (...a) => source.machineList(...a),
      meta: source.meta,
      get proposals() {
        return source.proposals
      },
    },
  }
}
