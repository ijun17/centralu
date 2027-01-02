import type { AgentAdapter } from '../adapters/contract.js'
import type { OwnAgents } from '../adapters/own/index.js'
import type { UiCrash } from '../ui-crash-log.js'
import type { MemoryProbe } from '../memory-probe.js'
import type { SessionProjects } from '../projects/port.js'
import type { CommandRunner, TerminalService } from '../terminal/index.js'
import type { UpdateService } from '../updates/port.js'
import type { UpdateApplyBroker } from '../updates/port.js'
import type { HostRequests } from '../host-requests.js'
import type { AgentVersionService } from '../updates/port.js'
import type { ToolSignIns } from '../tool-sign-ins.js'
import type { SessionSleeper, SessionsModule } from '../sessions/port.js'
import type { StopGate } from '../lifecycle/stop-gate.js'
import type {
  Miniapps,
  InlineViews,
  ViewHost,
} from '../miniapps/port.js'
import type { MiniappsAcrossDoor, HostMiniapps } from '../miniapps/port.js'
import type { Reports } from '../reports/port.js'
import type { UsedIn } from '../miniapps/used-in/port.js'
import type { HostUsage } from '../usage/port.js'
import type { SessionTools } from '../tools/session-tools.js'
import type { FirstScreen } from './at-once.js'
import type { ThemeFiles, UiPreferenceStore } from '../preferences/port.js'
import type { MailPerson, MailAcross, SchedulesDoor, SessionMail } from '../mail/port.js'
import type { MachinesPort } from '../machines/port.js'
import type { CredentialsReport } from '../lifecycle/serve-credentials.js'
import type {
  AllowedProgram,
  HostActivity,
  HostHandover,
  HubOffer,
  ToolName,
} from '@cc/protocol'

export type RpcServices = {
  programsMayStart?: Promise<unknown>
  firstScreen?: Pick<FirstScreen, 'asked' | 'answered'>
  terminals?: TerminalService
  updates?: UpdateService
  commands?: CommandRunner
  externalApps?: Miniapps
  usedIn?: UsedIn
  views?: ViewHost
  inlineViews?: InlineViews
  themes?: ThemeFiles
  reports?: Reports
  agentVersions?: AgentVersionService
  signIns?: ToolSignIns
  sleeper?: SessionSleeper
  machines?: MachinesPort
  stopHost?: (o: { forUpdate: boolean }) => void
  stopGate?: StopGate
  handover?: (h: HostHandover | null) => void
  systemEnding?: (cancelled: boolean) => void
  devTab?: (client: number) => string
  programs?: { list(): AllowedProgram[]; allow(name: string): { program: AllowedProgram; key: string }; revoke(id: string): void }
  ownAgents?: Pick<OwnAgents, 'list' | 'add' | 'change' | 'remove'>
  activity?: () => HostActivity
  updateApply?: UpdateApplyBroker
  hubs?: {
    offer(client: number, o: HubOffer): void
    on?(client: number): { id: string; name: string } | undefined
    awaitOffer?(client: number, sessionId: string): void
    appsOn?(client: number): { id: string; name: string } | undefined
  }
  mailAcross?: Pick<MailAcross, 'fromHub' | 'rows' | 'moveFromHub' | 'hostId'>
  appsAcross?: MiniappsAcrossDoor
  mailPerson?: MailPerson
  schedules?: SchedulesDoor
  requests?: Pick<HostRequests, 'list' | 'answer'>
  memoryProbe?: Pick<MemoryProbe, 'report'>
  serveCredentials?: (nonce?: string) => CredentialsReport | null
}

export type HostMembers = SessionsModule<SessionTools> & {
  readonly appsModule: HostMiniapps
  readonly mail: SessionMail
  readonly preferences: { readonly store: UiPreferenceStore }
  readonly projects: SessionProjects
  readonly usage: HostUsage
}

export const rpcMembers = (mgr: HostMembers) => ({
  apps: mgr.apps,
  appsModule: mgr.appsModule,
  archive: mgr.archive,
  assistantSlot: mgr.assistantSlot,
  cards: mgr.cards,
  children: mgr.children,
  context: mgr.context,
  externals: mgr.externals,
  handoffs: mgr.handoffs,
  inputs: mgr.inputs,
  layout: mgr.layout,
  mail: mgr.mail,
  processes: mgr.processes,
  projects: mgr.projects,
  record: mgr.record,
  remote: mgr.remote,
  sessionSettings: mgr.sessionSettings,
  starts: mgr.starts,
  table: mgr.table,
  toolQueries: mgr.toolQueries,
  toolRegistry: mgr.toolRegistry,
  tools: mgr.tools,
  turnContinue: mgr.turnContinue,
  usage: mgr.usage,
  worktree: mgr.worktree,
  prefs: mgr.preferences.store,
})

export type WholeHostContext = RpcServices & ReturnType<typeof rpcMembers> & {
  adapters: Map<ToolName, AgentAdapter>
  reportUiCrash: (c: UiCrash) => void
}
