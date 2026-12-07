import type { z } from 'zod'
import type { RpcMethodName, RpcMethods } from '@cc/protocol'
import type { CallContext } from '../transport/server.js'
import type { Rights } from '../transport/method-rights.js'
import type { Route } from '../links/routes.js'
import type { HostSessionManager } from '../host-session-manager.js'
import type { AgentAdapter } from '../adapters/contract.js'
import type { UiCrash } from '../ui-crash-log.js'
import type { TerminalService } from '../dev-services/terminal.js'
import type { CommandRunner } from '../dev-services/commands.js'
import type { UpdateService } from '../updates.js'
import type { UpdateApplyBroker } from '../update-apply.js'
import type { HostRequests } from '../host-requests.js'
import type { DevTabs } from '../transport/dev-tabs.js'
import type { AgentVersionService } from '../agent-versions.js'
import type { ToolSignIns } from '../tool-sign-ins.js'
import type { SessionSleeper } from '../sessions/sleep.js'
import type { StopGate } from '../lifecycle/stop-gate.js'
import type { ExternalApps } from '../apps/external/runtime.js'
import type { ThemeFiles } from '../themes.js'
import type { ViewHost } from '../views/view-host.js'
import type { MailPerson } from '../mail/person.js'
import type { MailAcross } from '../mail/across.js'
import type { LinkedAppCalls } from '../links/linked-app-calls.js'
import type { InlineViews } from '../inline-views.js'
import type { CredentialsReport } from '../lifecycle/serve-credentials.js'
import type {
  HostActivity,
  HostHandover,
  HubOffer,
  LinkedAppNoticeParams,
  MachineAutostartResult,
  MachineInfo,
  MachineInstallResult,
  MachineProbe,
  MachineUninstallResult,
  RemoteShell,
  SshHostList,
  ToolName,
} from '@cc/protocol'

/** The optional services a host has, by name: without one, that feature does not exist on this host (tests wire in what they need) */
export type RpcServices = {
  /** A deleted project's user-folder app gets its folder back once nothing archived names it (#1204, `UserAppAdoption.settle`) */
  settleDeletedProjects?: () => Promise<void>
  /** What deleting a project may do to its folder (#1301, `UserAppAdoption.outlook`); absent: nothing does */
  deleteOutlook?: (projectId: string) => Promise<'stays' | 'may_move' | 'around_may_move' | 'unsure'>
  terminals?: TerminalService
  updates?: UpdateService
  commands?: CommandRunner
  /**
   * The external app runtime (M4 A). When projects or trust change, **this door** tells it to rescan: the manager does not know
   * the runtime (the core does not know apps), and the runtime does not know the manager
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
  /** Linked machines (#82, links/links.ts). Without it this host links to nothing */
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
  /**
   * This host's project apps used by the hub's sessions, from the hub that offered apps on that connection only, and a hub's
   * app's notice to a session here that called it (#1938, docs/plans/remote-hub.md §13); absent: refused
   */
  appsAcross?: { calls: Pick<LinkedAppCalls, 'list' | 'call' | 'cancel'>; notice(hub: { id: string; name: string }, p: LinkedAppNoticeParams): Promise<void> }
  /** The person's side of the mailbox (#1347, mail/person.ts); without it this host has no Inbox mail */
  mail?: MailPerson
  /** The calls of the limited credential waiting for the person (#1405, host-requests.ts) */
  requests?: Pick<HostRequests, 'list' | 'answer'>
  /** A `centralu serve` host's full credentials as the launcher lists them (#1405, `host.credentials`); absent or null: none */
  serveCredentials?: (nonce?: string) => CredentialsReport | null
}

/** What the `machines.*` methods need from the hub's links (links/links.ts) */
export type MachinesPort = {
  list(): MachineInfo[]
  add(spec: { name: string; sshTarget: string; shell: RemoteShell; wslDistro?: string | null; command?: string | null; dataDir?: string | null }): MachineInfo
  remove(id: string): Promise<void>
  reconnect(id: string, opts?: { start?: boolean }): MachineInfo
  /** Closes the link until the person connects it again (#1134) */
  disconnect(id: string): Promise<MachineInfo>
  /** One of the machine's other full credentials withdrawn there (#1405) */
  revokeCredential(id: string, credentialId: string): Promise<MachineInfo>
  /** Auto reconnect on or off (#1341) */
  setAutoReconnect(id: string, autoReconnect: boolean): MachineInfo
  acceptVersions(id: string): MachineInfo
  install(id: string): Promise<MachineInstallResult>
  /** `unasked`: no one approved it, automatic updates cover it (#1508); it stops no session it cannot see */
  update(id: string, opts?: { when?: 'idle' | 'now'; unasked?: boolean }): Promise<MachineInstallResult>
  /** Ends an update's wait for the sessions there to finish (#1399) */
  cancelUpdate(id: string): MachineInfo
  rollback(id: string): Promise<MachineInstallResult>
  uninstall(id: string): Promise<MachineUninstallResult>
  /** The ssh config's hosts, and what one target runs (#514) */
  sshHosts(): Promise<SshHostList>
  probe(sshTarget: string): Promise<MachineProbe>
  /** Tells every connected machine the agent settings this hub governs (`HUB_SETTINGS`); best effort, a machine from before one keeps its own */
  offerHubSettings?(): Promise<void>
  /** Whether this host links any machine, started or not */
  linksMachines?(): boolean
  autostart(id: string, on?: boolean): Promise<MachineAutostartResult>
  activity(id: string): Promise<HostActivity | null>
  /** That machine's "Allow auto from a linked computer", read or set over the link (#1273) */
  hubAuto(id: string, allowed?: boolean): Promise<'on' | 'off' | 'unreachable'>
  /** Every connected machine on an older release starts following this hub's version (#1508), as automatic updates went on */
  followHub?(): void
}

/**
 * What a handler is given (docs/architecture.md §2): for now the whole bag every handler shared. Each module's step narrows its
 * own; rpc.test.ts lists the declaration files that still take it, a list that only shrinks
 */
export type WholeHostContext = RpcServices & {
  mgr: HostSessionManager
  adapters: Map<ToolName, AgentAdapter>
  /** `ui.reportCrash`'s log: a capped line on stderr, counted per handler (ui-crash-log.ts) */
  reportUiCrash: (c: UiCrash) => void
}

type Params<M extends RpcMethodName> = z.output<(typeof RpcMethods)[M]['params']>
type Handler<P, C> = (params: P, ctx: C, call?: CallContext) => Promise<unknown>

/** One RPC method of the host: what the limited credential may do with it, how it reaches a linked machine, and what runs it */
export type Declaration<C> = {
  readonly method: RpcMethodName
  readonly rights: Rights
  readonly route: Route
  /** The parameters reach the handler as sent (`declare`) */
  readonly raw: boolean
  readonly handler: Handler<never, C>
}

/**
 * Declares `method` by its wire name; the dispatcher (rpc.ts) parses its parameters once before the handler runs. `raw` hands
 * them over as sent: to a handler that takes none, or one that checks something first (`host.stop` that it can stop, the rest
 * that their optional service is there), so a host without it answers that, not a validation error
 */
export function declare<M extends RpcMethodName, C>(method: M, d: { rights: Rights; route: Route; handler: Handler<Params<M>, C> }): Declaration<C>
export function declare<M extends RpcMethodName, C>(method: M, d: { rights: Rights; route: Route; raw: true; handler: Handler<unknown, C> }): Declaration<C>
export function declare<C>(method: RpcMethodName, d: { rights: Rights; route: Route; raw?: true; handler: Handler<never, C> }): Declaration<C> {
  return { method, rights: d.rights, route: d.route, raw: d.raw === true, handler: d.handler }
}

/** The answer of a method that only does something: `ack(work)` runs the work as an argument and answers `{ ok: true }` */
export const ack = (_done?: unknown) => ({ ok: true as const })
