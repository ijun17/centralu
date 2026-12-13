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
import type { AppsAcrossDoor, HostApps } from '../apps/port.js'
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

/** The optional services a host has, by name: without one, that feature does not exist on this host (tests wire in what they need) */
export type RpcServices = {
  /** A deleted project's user-folder app gets its folder back once nothing archived names it (#1204, `UserAppAdoption.settle`) */
  settleDeletedProjects?: () => Promise<void>
  /** What deleting a project may do to its folder (#1301, `UserAppAdoption.outlook`); absent: nothing does */
  deleteOutlook?: DeleteOutlook
  terminals?: TerminalService
  updates?: UpdateService
  commands?: CommandRunner
  /**
   * The external app runtime (M4 A). When projects or trust change, **this door** tells it to rescan: the sessions module does not know
   * the runtime (the core does not know apps), and the runtime does not know the sessions module
   */
  externalApps?: ExternalApps
  /** App view hosting (M4 B-3) — the sandbox proxy's address and the resource a view reads */
  views?: ViewHost
  /** An app view inside a conversation (M4 B-1) — the instance a session's app call opened. Closing it also updates this side's record */
  inlineViews?: InlineViews
  /** The themes folder (#312, themes.ts) */
  themes?: ThemeFiles
  /** The installed agent CLIs, and moving sessions to them (#297, agent-versions.ts) */
  agentVersions?: AgentVersionService
  /** A tool a turn found signed out, and found signed in again by a detect (tool-sign-ins.ts) */
  signIns?: ToolSignIns
  /** Putting idle sessions to sleep (#568, sessions/sleep.ts) */
  sleeper?: SessionSleeper
  /** Linked machines (#82, machines/links-registry.ts). Without it this host links to nothing */
  machines?: MachinesPort
  /**
   * Ends this host as a signal would (`host.stop`, `centralu serve --stop`), after the answer is on its way. Absent under the
   * app's keeper, which would only start it again. `forUpdate` (#1618): the turns it ends are listed for the next host
   */
  stopHost?: (o: { forUpdate: boolean }) => void
  /** `host.stop {ifIdle}`'s check and refusal of new work (#1224, lifecycle/stop-gate.ts); without it `ifIdle` is refused */
  stopGate?: StopGate
  /** Where `host.handover` is kept and said (#1224) */
  handover?: (h: HostHandover | null) => void
  /** What `host.systemEnding` tells: the system is ending, or (`cancelled`) is no longer (#1970, lifecycle/system-end.ts) */
  systemEnding?: (cancelled: boolean) => void
  /** The dev browser tabs the person trusted (transport/dev-tabs.ts); absent on a `centralu serve` host, which has no such tabs */
  devTabs?: DevTabs
  /** What would stop if this host stopped now (`host.activity`, idle.ts `activityCounts`) */
  activity?: () => HostActivity
  /** The windows' answers to an agent's "Apply now" (#665, update-apply.ts) */
  updateApply?: UpdateApplyBroker
  /** Hubs offering the reverse direction (#550, links/linked-hubs.ts), by connection; without it an offer is taken and forgotten */
  hubs?: {
    offer(client: number, o: HubOffer): void
    /** The hub that offered on this connection, if one did: a session it creates with `fromHub` records it (#2067) */
    on?(client: number): { id: string; name: string } | undefined
    /** A session a hub created on this connection before offering here: recorded once it offers (#2067) */
    awaitOffer?(client: number, sessionId: string): void
    /** The hub that offered apps on this connection, if one did (#1938) */
    appsOn?(client: number): { id: string; name: string } | undefined
  }
  /** Mail across linked machines (#2067 item 2, mail/across.ts), from the hub that offered on that connection only; absent: refused */
  mailAcross?: Pick<MailAcross, 'fromHub' | 'rows' | 'moveFromHub' | 'hostId'>
  /** This host's project apps used by the hub's sessions, from the hub that offered apps on that connection only, and a hub's app's notice to a session here that called it (#1938, docs/plans/remote-hub.md §13); absent: refused */
  appsAcross?: AppsAcrossDoor
  /** The person's side of the mailbox (#1347, mail/person.ts); without it this host has no Inbox mail */
  mailPerson?: MailPerson
  /** The calls of the limited credential waiting for the person (#1405, host-requests.ts) */
  requests?: Pick<HostRequests, 'list' | 'answer'>
  /** The memory probe (#2792, memory-probe.ts); absent: a window's report is answered off */
  memoryProbe?: Pick<MemoryProbe, 'report'>
  /** A `centralu serve` host's full credentials as the launcher lists them (#1405, `host.credentials`); absent or null: none */
  serveCredentials?: (nonce?: string) => CredentialsReport | null
}

/** The sessions module's members the handlers reach, flat as the services are */
export type RpcMembers = Pick<SessionsModule<SessionTools>, 'apps' | 'archive' | 'assistantSlot' | 'cards' | 'context' | 'externals' | 'handoffs' | 'inputs' | 'layout' | 'processes' | 'record' | 'remote' | 'sessionSettings' | 'starts' | 'table' | 'toolQueries' | 'toolRegistry' | 'tools' | 'turnContinue' | 'worktree'> & {
  readonly appsModule: HostApps
  readonly mail: SessionMail
  readonly prefs: UiPreferenceStore
  readonly projects: SessionProjects
  readonly usage: HostUsage
}

/** The host's members the window door is built over: the preferences' store is the handlers' `prefs` */
export type HostMembers = Omit<RpcMembers, 'prefs'> & { readonly preferences: { readonly store: RpcMembers['prefs'] } }

/** What the handler table is given (docs/architecture.md §2): every declaration names the part of it its handlers reach, and none takes it whole (rpc.test.ts) */
export type WholeHostContext = RpcServices & RpcMembers & {
  adapters: Map<ToolName, AgentAdapter>
  /** `ui.reportCrash`'s log: a capped line on stderr, counted per handler (ui-crash-log.ts) */
  reportUiCrash: (c: UiCrash) => void
}
