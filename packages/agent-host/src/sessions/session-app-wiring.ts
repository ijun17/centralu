import { parseJson } from '../dev-services/store/json.js'
import { isObj } from '../json-value.js'
import { UNKNOWN_PRESET, USER_APP_SCOPE, appKeyOf, type AppReach, type LinkedAppNoticeParams, type LinkedApproveParams, type NormalizedEvent, type PermissionPreset, type SessionInfo, isAssistantKind, sameApp } from '@cc/protocol'
import { LINKED_FRESH_MS } from '../links/linked-apps.js'
import { qualify } from '../links/machine-ids.js'
import type { AppToolSpec, SessionApps } from '../adapters/contract.js'
import type { RoleName } from '../apps/contract.js'
import type { AppRef, BrokerHost, ExternalApps } from '../apps/external/runtime.js'
import { rpcError } from '../rpc-error.js'
import { AppAccess, writeAppFlag, type AppFlag, type AttachTexts } from './app-access.js'
import type { AppCallTexts } from './app-results.js'
import type { AppSessions, AppSessionsHost } from './app-sessions.js'
import type { DelegationHost } from './delegation-host.js'
import type { AppMail } from '../mail/mail-reads.js'
import type { HostCards } from './host-cards.js'
import type { AssistantProposals } from './assistant-proposals.js'
import type { RestartHost } from './restart-policy.js'
import type { SessionRoleHost } from './delegation-host.js'
import { APP_NAMES_PREFIX, SessionAppsHub, type LinkedApprove } from './session-apps.js'
import type { SessionTrashHost } from './session-trash.js'
import type { ToolQueriesHost } from './tool-queries.js'
import { isAppAgent } from './session-facts.js'

/** `orchestrator_apps_notice:<session id>`: set once an Assistant's first turn by a build since #1205 has gone in (purged with the session) */
export const ROOT_APPS_NOTICE_PREFIX = 'orchestrator_apps_notice:'

/**
 * What the app wiring reaches of the session manager (#428), typed as the manager declares each member. The manager
 * builds it with getters for its fields (`SessionManager.parts`), so each is read when used, never kept.
 */
export type SessionAppWiringHost = Pick<DelegationHost, 'adapters' | 'presetAsks' | 'trustGate' | 'builderRefOf' | 'ensureProjectAccess' | 'handles' | 'meta' | 'onEvent' | 'sessionTexts' | 'store'> &
  Pick<AppSessionsHost, 'defaultToolFor'> &
  Pick<SessionTrashHost, 'restartPolicy'> &
  Pick<RestartHost, 'restartSession'> &
  Pick<ToolQueriesHost, 'cacheLedger'> &
  Pick<SessionRoleHost, 'roleOf'> & {
    /** A session's row, or `session_not_found` */
    sessionOf: (sessionId: string) => SessionInfo
    readonly appSessions: Pick<AppSessions, 'appHostData' | 'startAppAgent' | 'archiveAppAgent'>
    /** Mail from an app to a session, and what an app reads of its mail (design §7, §12): `MailSessionsView` */
    readonly mail: AppMail
    readonly hostCards: Pick<HostCards, 'askHost'>
    migrateApprovedMcpServers: AssistantProposals['migrateApprovedMcpServers']
    /** The MCP module's words for an app call and an attach, and the `run_status` tool it adds to every app (tools/app-call-texts.ts) */
    readonly appCallTexts: AppCallTexts
    readonly attachTexts: AttachTexts
    readonly runStatusSpec: AppToolSpec
  }

/**
 * The external app runtime as the sessions meet it (M4 A-5, #371): the hub that attaches apps to a session, another
 * project's apps attached on demand, the session's share of the broker, and an app set that changed under a live
 * process. Moved out of the session manager as it was (#428); what it reaches of the manager is `SessionAppWiringHost`.
 */
export class SessionAppWiring {
  constructor(private readonly host: SessionAppWiringHost) {}

  /**
   * Where external apps are attached to a session (M4 A-5). It is null on a host with no runtime
   * (most tests), and in that case the session accepts no apps — it is optional, like any other
   * service.
   */
  appsHub: SessionAppsHub | null = null
  /** Another project's apps, attached on demand (#371 part A) — null exactly when `appsHub` is */
  appAccess: AppAccess | null = null
  /**
   * What the app checks need of a session being started (`createSession`), by id, until its row is saved (#1638): the tool profile and the preset
   * are read from the host's record of sessions, which does not have it yet, and a handoff's copied apps are counted when the process starts
   */
  readonly starting = new Map<string, { permissionPreset: PermissionPreset; role: RoleName | null }>()

  /** The session's share of the broker's body (M4 D) — called only after the runtime's gate has verified the
   * declaration */
  private brokerHost(): BrokerHost {
    return {
      defaultAgentTool: (projectId) => this.host.defaultToolFor(projectId),
      startAgent: (req) => this.host.appSessions.startAppAgent(req),
      hostData: (name, app) => this.host.appSessions.appHostData(name, app),
      agentLabel: (tool) => this.host.adapters.get(tool)?.descriptor.label ?? tool,
      // A session of a linked host that called the app hears it there (#1938); one of this host's gets it as mail, needing no reply
      appNotice: async (sessionId, text, app) => {
        const linked = this.linkedNotice?.(sessionId, text, app)
        if (linked) return linked
        this.host.mail.appMail({ projectId: app.projectId, appId: app.appId }, sessionId, { text, needsReply: false })
      },
      appAnswers: (app, mailId) => this.host.mail.appAnswers(app, mailId),
      appArchive: (app, sessionId) => this.host.appSessions.archiveAppAgent(app, sessionId),
    }
  }

  /** Where an app's notice to a session of a linked host goes (#1938, links/apps-across.ts `linkedNotices`); null: its own */
  private linkedNotice: ((sessionId: string, text: string, app: { appId: string; projectId: string | null; name: string }) => Promise<void> | null) | null = null

  useLinkedNotices(fn: NonNullable<SessionAppWiring['linkedNotice']>): void {
    this.linkedNotice = fn
  }

  /** Where a hop for a linked host's session is decided (links/apps-across.ts `linkedApprovals`) */
  private linkedApprove: LinkedApprove | null = null

  useLinkedApprovals(fn: LinkedApprove): void {
    this.linkedApprove = fn
    this.appsHub?.useLinkedApprovals(fn)
  }

  /** A linked host's ask about a hop of a chain made for a session here (`host.approveAppCall`, `hub.approveAppCall`): `approveForLinked` */
  async linkedApproveIn(peer: { id: string; name: string }, p: LinkedApproveParams, signal: AbortSignal): Promise<{ refused: string | null }> {
    if (!this.host.meta.get(p.session) || !this.appsHub) throw rpcError('That session is not here')
    return { refused: (await this.appsHub.approveForLinked(peer, p, signal)) ?? null }
  }

  /**
   * A linked host's app's notice to a session here (#1938, `host.appNotice` / `hub.appNotice`): mail from that app, needing no
   * reply, as an app here sends (design §12), only to a session that has that app now (it called it, so it holds it). The
   * app's project is named by the host it came from (`hostId`, the link's), never by the notice
   */
  async linkedNoticeIn(hostId: string, p: LinkedAppNoticeParams): Promise<void> {
    const m = this.host.meta.get(p.session)
    const hub = this.appsHub
    if (!m || !hub || this.isAppAgentSession(m)) throw rpcError('That session is not here')
    const ref = { projectId: qualify(hostId, p.projectId), appId: p.appId }
    await hub.opts.linked?.refresh(m.id, LINKED_FRESH_MS, undefined, hostId)
    const key = { id: m.id, kind: m.kind, projectId: m.projectId, builderOf: this.host.builderRefOf(m) }
    if (!hub.refsFor(key).some((h) => sameApp(h.ref, ref))) throw rpcError('That session does not use this app')
    this.host.mail.appMail(ref, m.id, { text: p.text, needsReply: false })
  }
  useExternalApps(rt: ExternalApps, opts?: Omit<ConstructorParameters<typeof SessionAppsHub>[1], 'onDemand' | 'texts' | 'runStatus'>): void {
    this.appAccess?.dispose()
    this.appsHub?.dispose()
    /*
     * What a session attached itself (#371 part A) is counted by the hub on every count, through this
     * port — the hub keeps no copy, so the person's sharing switch and consent are read fresh each time.
     */
    const settings = this.host.store.settings
    this.appsHub = new SessionAppsHub(rt, {
      ...opts,
      texts: this.host.appCallTexts,
      runStatus: this.host.runStatusSpec,
      // The person's say on an app call, at the call (#2231): the preset now, and the host's card
      approval: {
        preset: (id) => (this.host.meta.get(id) ?? this.starting.get(id))?.permissionPreset ?? UNKNOWN_PRESET,
        // The preset is decided at the call (`asksAbout`), so the card stands whatever the session's preset
        ask: (id, detail, signal) => this.host.hostCards.askHost(id, detail, signal),
      },
      // The names a session has seen stay with their apps for its life (#1141), kept with the session
      names: {
        load: (id) => {
          const raw = parseJson(settings.appSetting(`${APP_NAMES_PREFIX}${id}`))
          return isObj(raw) ? Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string')) : {}
        },
        save: (id, names) => settings.setAppSetting(`${APP_NAMES_PREFIX}${id}`, JSON.stringify(names)),
      },
      projectName: (id) => this.host.store.projects.listProjects().find((p) => p.id === id)?.name,
      onDemand: {
        attached: (id) => this.appAccess?.attached(id) ?? [],
        /*
         * Only while the session holds the reader set (#382): an `app` call and detach_app are part of it, so a
         * session the person turned the set off for (or that became a manager) would keep tools it can no
         * longer detach. The records stay; they count again once the set is back. The Assistant holds them
         * as commands (#1205), for the root apps it attaches.
         */
        allowed: (session, app) => {
          const role = this.host.roleOf(session.id) ?? this.starting.get(session.id)?.role ?? null
          return role !== null && (this.appAccess?.allowed(session, app) ?? false)
        },
      },
    })
    if (this.linkedApprove) this.appsHub.useLinkedApprovals(this.linkedApprove)
    this.appAccess = new AppAccess({
      texts: this.host.attachTexts,
      reachUnasked: (id) => !this.host.presetAsks(id, 'projectAccess', true),
      trustGate: (...a) => this.host.trustGate(...a),
      hub: this.appsHub,
      store: this.host.store,
      session: (id) => {
        const m = this.host.meta.get(id)
        if (!m || this.isAppAgentSession(m)) return null
        return { id: m.id, kind: m.kind, projectId: m.projectId, builderOf: this.host.builderRefOf(m) }
      },
      projects: () => this.host.store.projects.listProjects().map((p) => ({ id: p.id, name: p.name })),
      ensureAccess: (id, to, what, signal) => this.host.ensureProjectAccess(id, to, what, signal),
      ...(opts?.toolListWaitMs !== undefined ? { toolListWaitMs: opts.toolListWaitMs } : {}),
    })
    /*
     * Progress text sent by a session's app call (M4 D) — a line like "waiting on the person to
     * approve in session X" is attached as running output to that call's tool card
     * (`tool_output_delta`: a display-only chunk, never recorded). While an agent an app asked for is
     * waiting on the person, the calling session's card otherwise says nothing but "still running".
     */
    this.appsHub.onCallProgress((p) => {
      if (this.host.meta.has(p.sessionId)) this.host.onEvent({ type: 'tool_output_delta', sessionId: p.sessionId, callId: p.callId, text: `${p.message}\n` })
    })
    // The session's share of the broker's body (M4 D) — the runtime knows nothing about sessions, so this is
    // filled in here
    rt.attachBrokerHost(this.brokerHost())
    // Migrates a previously approved MCP server into an app (A-7) — this runs before any session comes up, so
    // the Assistant has it from the very start
    this.host.migrateApprovedMcpServers(rt)
  }

  /**
   * Whether a session can use one app's tools right now (#308, `apps.reach`) — asked when an item from
   * that app's view is dropped on the session's composer. Decision 4 with the session as `appsFor`
   * sees it (a session stood up by an app gets none).
   */
  appReach(sessionId: string, ref: AppRef): AppReach {
    const m = this.host.sessionOf(sessionId)
    if (!this.appsHub) return { reachable: false, reason: 'unavailable' }
    const key = this.isAppAgentSession(m) ? null : { id: m.id, kind: m.kind, projectId: m.projectId, builderOf: this.host.builderRefOf(m) }
    return this.appsHub.reach(key, ref)
  }

  /** The hub for a session's app attachments — an inline app view (M4 B-1) listens to a session's app calls
   * here. null if there is no runtime */
  sessionAppsHub(): SessionAppsHub | null {
    return this.appsHub
  }

  /**
   * An inline app view's event (M4 B-1). This event is produced by the host (inline-views.ts), not an
   * adapter, but goes through the same path — recorded (open and rejected only, with no body) and
   * broadcast. An event for a deleted session is dropped.
   */
  recordAppView(e: Extract<NormalizedEvent, { type: 'app_view' }>): void {
    if (!this.host.meta.has(e.sessionId)) return
    this.host.onEvent(e)
  }

  /**
   * The line an Assistant reads once, on its first turn since #1205, when it had root apps attached before: its earlier
   * turns used `mcp__app-<id>__*` names that are gone now, and nothing else tells it why. Asked on every turn delivered;
   * the first one for an Assistant marks it (`ROOT_APPS_NOTICE_PREFIX`), whether or not there was anything to say,
   * so a new Assistant, or one that attaches a root app later, never reads it. "Had root apps" is read from the names
   * it has seen (`session_app_names:<id>`, #1141): a project's key there, for an Assistant, was a root app given to
   * it, unless it is attached now (one carried through an adoption, `UserAppAdoptionRecords.carry`).
   */
  rootAppsNotice(sessionId: string): string | null {
    const m = this.host.meta.get(sessionId)
    if (!m || !isAssistantKind(m.kind)) return null
    const settings = this.host.store.settings
    const key = `${ROOT_APPS_NOTICE_PREFIX}${sessionId}`
    if (settings.appSetting(key) !== null) return null
    settings.setAppSetting(key, '1')
    const book = parseJson(settings.appSetting(`${APP_NAMES_PREFIX}${sessionId}`))
    if (!isObj(book)) return null
    const attached = new Set((this.appAccess?.attached(sessionId) ?? []).map((x) => appKeyOf(x.ref)))
    const hadRootApp = Object.keys(book).some((k) => !k.startsWith(`${USER_APP_SCOPE}/`) && !attached.has(k))
    return hadRootApp ? this.host.sessionTexts.rootApps : null
  }

  /**
   * Sets one of a project app's switches (`AppFlag`): sharing (#371 part A), or off on this computer (#1938, `apps.setOff`,
   * docs/plans/remote-hub.md §13.7). The runtime reads them fresh; off also stops a running copy, and the session side
   * recounts, so no session here keeps an app that is off.
   */
  setAppFlag(flag: AppFlag, ref: { projectId: string; appId: string }, on: boolean): void {
    const rt = this.requireAppsHub().rt
    if (!rt.list().some((a) => sameApp(a, ref))) {
      throw rpcError(`No such app: ${ref.appId}`)
    }
    writeAppFlag(this.host.store.settings, flag, ref, on)
    rt.appSettingsChanged(ref)
  }

  requireAppAccess(): AppAccess {
    if (!this.appAccess) throw rpcError('External apps are unavailable')
    return this.appAccess
  }

  requireAppsHub(): SessionAppsHub {
    if (!this.appsHub) throw rpcError('External apps are unavailable')
    return this.appsHub
  }

  /** App attachment for a single handle — passed to the adapter, and closed together whenever the adapter
   * that owns it closes */
  appsFor(m: Pick<SessionInfo, 'id' | 'kind' | 'projectId' | 'appId'>): SessionApps | undefined {
    /*
     * No app is ever attached to an agent session stood up at an app's request (M4 D-1) — not even on
     * resume (a person continuing the conversation after it finished). Attaching one would let that
     * session's agent call a project's own apps. That would let apps not even in `uses.apps` become
     * reachable through the agent (the agent carries an app's own declaration past its boundary), and
     * a called app asking for another agent would form a loop that sits entirely outside the chain (the
     * depth limit only counts a chain of app-to-app calls). The agent here only ever unpacks a single
     * piece of text the app handed it.
     */
    if (this.isAppAgentSession(m)) return undefined
    // A builder session receives its own app (C-3) — a user-folder app only ever goes to the Assistant
    // under decision 4, so it is added here
    return this.appsHub?.attach({ id: m.id, kind: m.kind, projectId: m.projectId, builderOf: this.host.builderRefOf(m) }) ?? undefined
  }

  /** Is this an agent session stood up at an external app's request (M4 D-1; `isAppAgent` in tool-profiles.ts) */
  isAppAgentSession(m: Pick<SessionInfo, 'id' | 'kind' | 'projectId' | 'appId'>): boolean {
    return isAppAgent({ kind: m.kind, appId: m.appId ?? null, builder: this.host.builderRefOf(m) !== null })
  }
}
