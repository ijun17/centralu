import type { AgentAdapter } from '../adapters/contract.js'
import type { UiCrash } from '../ui-crash-log.js'
import type { MemoryProbe } from '../memory-probe.js'
import type { DeleteOutlook, SessionProjects } from '../projects/port.js'
import type { CommandRunner, TerminalService } from '../terminal/index.js'
import type { UpdateService } from '../updates/port.js'
import type { UpdateApplyBroker } from '../updates/port.js'
import type { HostRequests } from '../host-requests.js'
import type { DevTabs } from '../transport/dev-tabs.js'
import type { AgentVersionService } from '../updates/port.js'
import type { ToolSignIns } from '../tool-sign-ins.js'
import type { SessionSleeper, SessionsModule } from '../sessions/port.js'
import type { StopGate } from '../lifecycle/stop-gate.js'
import type {
  ExternalApps,
  InlineViews,
  ViewHost,
} from '../apps/port.js'
import type { AppsAcrossDoor, HostApps, Reports } from '../apps/port.js'
import type { HostUsage } from '../usage/port.js'
import type { SessionTools } from '../tools/session-tools.js'
import type { ThemeFiles, UiPreferenceStore } from '../preferences/port.js'
import type { MailPerson, MailAcross, SessionMail } from '../mail/port.js'
import type { MachinesPort } from '../machines/port.js'
import type { CredentialsReport } from '../lifecycle/serve-credentials.js'
import type {
  HostActivity,
  HostHandover,
  HubOffer,
  ToolName,
} from '@cc/protocol'

export type RpcServices = {
  settleDeletedProjects?: () => Promise<void>
  deleteOutlook?: DeleteOutlook
  terminals?: TerminalService
  updates?: UpdateService
  commands?: CommandRunner
  externalApps?: ExternalApps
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
  devTabs?: DevTabs
  activity?: () => HostActivity
  updateApply?: UpdateApplyBroker
  hubs?: {
    offer(client: number, o: HubOffer): void
    on?(client: number): { id: string; name: string } | undefined
    awaitOffer?(client: number, sessionId: string): void
    appsOn?(client: number): { id: string; name: string } | undefined
  }
  mailAcross?: Pick<MailAcross, 'fromHub' | 'rows' | 'moveFromHub' | 'hostId'>
  appsAcross?: AppsAcrossDoor
  mailPerson?: MailPerson
  requests?: Pick<HostRequests, 'list' | 'answer'>
  memoryProbe?: Pick<MemoryProbe, 'report'>
  serveCredentials?: (nonce?: string) => CredentialsReport | null
}

export type RpcMembers = Pick<SessionsModule<SessionTools>, 'apps' | 'archive' | 'assistantSlot' | 'cards' | 'context' | 'externals' | 'handoffs' | 'inputs' | 'layout' | 'processes' | 'record' | 'remote' | 'sessionSettings' | 'starts' | 'table' | 'toolQueries' | 'toolRegistry' | 'tools' | 'turnContinue' | 'worktree'> & {
  readonly appsModule: HostApps
  readonly mail: SessionMail
  readonly prefs: UiPreferenceStore
  readonly projects: SessionProjects
  readonly usage: HostUsage
}

export type HostMembers = Omit<RpcMembers, 'prefs'> & { readonly preferences: { readonly store: RpcMembers['prefs'] } }

export type WholeHostContext = RpcServices & RpcMembers & {
  adapters: Map<ToolName, AgentAdapter>
  reportUiCrash: (c: UiCrash) => void
}
