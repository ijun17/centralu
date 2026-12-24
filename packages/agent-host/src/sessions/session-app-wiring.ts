import { z } from 'zod'
import type { SessionEvents } from './port.js'
import { MiniappLateTexts, type MiniappLateTextsHost } from './miniapp-late-texts.js'
import { MiniappStartTexts, type MiniappStartTextsHost } from './miniapp-start-texts.js'
import type { SessionAssistant } from './assistant/port.js'
import type { ToolRegistry } from './tool-registry.js'
import type { AgentTools } from './ports.js'
import type { SessionCore, SessionTable } from './session-core.js'
import type { SessionTexts } from './session-texts.js'
import { parseJson } from '../kernel/json.js'
import { isObj, tryParseJson } from '../kernel/json-value.js'
import { UNKNOWN_PRESET, errorMessage, USER_APP_SCOPE, appKeyOf, type AppReach, type LinkedAppNoticeParams, type LinkedApproveParams, type NormalizedEvent, type SessionInfo, isAssistantKind, sameApp } from '@cc/protocol'
import { qualify } from '../links/machine-ids.js'
import type { AppToolSpec, SessionApps } from '../adapters/contract.js'
import type { MiniappAccess, MiniappCallTexts, MiniappRef, MiniappSessionKey, AttachTexts, BrokerHost, Miniapps, LinkedApprove, SessionMiniappsHub } from '../miniapps/port.js'
import { later } from '../kernel/later.js'
import { rpcError } from '../kernel/rpc-error.js'
import type { SessionCards } from './cards/port.js'
import type { HostTenure } from './host-tenure.js'
import { isAppAgent, wasBuilder } from './session-facts.js'
import type { SessionsModules } from './other-modules.js'

export const ROOT_APPS_NOTICE_PREFIX = 'orchestrator_apps_notice:'

const onlyMiniappKey = (sessionId: string) => `only_miniapp:${sessionId}`
const OnlyMiniapp = z.object({ projectId: z.string().nullable(), appId: z.string() })

export type SessionAppWiringHost = Pick<SessionCore, 'adapters' | 'meta' | 'rowOf' | 'store'> & Pick<SessionTable, 'sessionOf'> & { readonly appCallTexts: MiniappCallTexts; readonly attachTexts: AttachTexts; readonly runStatusSpec: Omit<AppToolSpec, 'name'>; readonly sessionTexts: SessionTexts } & MiniappStartTextsHost & MiniappLateTextsHost

export type SessionAppWiringOwn = {
  readonly assistantSlot: Pick<SessionAssistant, 'proposals'>
  readonly cards: Pick<SessionCards, 'hostCards'>
  readonly events: Pick<SessionEvents, 'onEvent'>
  readonly tenure: Pick<HostTenure, 'lettingGo'>
  readonly toolRegistry: Pick<ToolRegistry, 'defaultToolFor'>
  readonly tools: Pick<AgentTools, 'roleOf'>
}

export class SessionAppWiring {
  constructor(
    private readonly host: SessionAppWiringHost,
    private readonly own: () => SessionAppWiringOwn,
    private readonly modules: () => Pick<SessionsModules, 'apps' | 'mail' | 'projects'>,
  ) {
    this.startTexts = new MiniappStartTexts(host)
    this.lateTexts = new MiniappLateTexts(host, {
      startTexts: this.startTexts,
      notice: (...mail) => this.modules().mail.view.notice(...mail),
      linkedChild: (sessionId) => this.modules().mail.view.onLinkedMachine(sessionId),
      hostIsLeaving: () => this.own().tenure.lettingGo(),
    })
  }

  readonly startTexts: MiniappStartTexts
  readonly lateTexts: MiniappLateTexts
  appsHub: SessionMiniappsHub | null = null
  appAccess: MiniappAccess | null = null

  private brokerHost(): BrokerHost {
    return {
      defaultAgentTool: (projectId) => this.own().toolRegistry.defaultToolFor(projectId),
      startAgent: (req) => this.modules().apps.sessions.startAppAgent(req),
      agentLabel: (tool) => this.host.adapters.get(tool)?.descriptor.label ?? tool,
      appNotice: async (sessionId, text, app) => {
        const linked = this.linkedNotices.peek()?.(sessionId, text, app)
        if (linked) return linked
        this.modules().mail.view.appMail({ projectId: app.projectId, appId: app.appId }, sessionId, { text, needsReply: false })
      },
      appAnswers: (app, mailId) => this.modules().mail.view.appAnswers(app, mailId),
      appArchive: (app, sessionId) => this.modules().apps.sessions.archiveAppAgent(app, sessionId),
    }
  }

  readonly linkedNotices = later<(sessionId: string, text: string, app: { appId: string; projectId: string | null; name: string }) => Promise<void> | null>("a linked host's mini app notices")
  readonly linkedApprovals = later<LinkedApprove>("a linked host's hop asks")

  async linkedApproveIn(peer: { id: string; name: string }, p: LinkedApproveParams, signal: AbortSignal): Promise<{ refused: string | null }> {
    if (!this.host.meta.get(p.session) || !this.appsHub) throw rpcError('That session is not here')
    return { refused: (await this.appsHub.approveForLinked(peer, p, signal)) ?? null }
  }

  async linkedNoticeIn(hostId: string, p: LinkedAppNoticeParams): Promise<void> {
    const m = this.host.meta.get(p.session)
    const hub = this.appsHub
    if (!m || !hub || this.isAppAgentSession(m)) throw rpcError('That session is not here')
    const ref = { projectId: qualify(hostId, p.projectId), appId: p.appId }
    await hub.opts.linked?.refresh(m.id, this.modules().apps.LINKED_FRESH_MS, undefined, hostId)
    const key = { id: m.id, kind: m.kind, projectId: m.projectId }
    if (!hub.refsFor(key).some((h) => sameApp(h.ref, ref))) throw rpcError('That session does not use this mini app')
    this.modules().mail.view.appMail(ref, m.id, { text: p.text, needsReply: false })
  }

  attachRuntime(rt: Miniapps, opts?: Omit<ConstructorParameters<typeof SessionMiniappsHub>[1], 'onDemand' | 'texts' | 'runStatus' | 'linkedApprovals'>): void {
    this.appAccess?.dispose()
    this.appsHub?.dispose()
    const settings = this.host.store.settings
    this.appsHub = new (this.modules().apps.SessionMiniappsHub)(rt, {
      ...opts,
      linkedApprovals: this.linkedApprovals,
      texts: this.host.appCallTexts,
      runStatus: this.host.runStatusSpec,
      approval: {
        preset: (id) => this.host.rowOf(id)?.permissionPreset ?? UNKNOWN_PRESET,
        ask: (id, detail, signal) => this.own().cards.hostCards.askHost(id, detail, signal),
      },
      names: {
        load: (id) => {
          const raw = parseJson(settings.appSetting(`${this.modules().apps.MINIAPP_NAMES_PREFIX}${id}`))
          return isObj(raw) ? Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string')) : {}
        },
        save: (id, names) => settings.setAppSetting(`${this.modules().apps.MINIAPP_NAMES_PREFIX}${id}`, JSON.stringify(names)),
      },
      projectName: (id) => this.host.store.projects.listProjects().find((p) => p.id === id)?.name,
      onDemand: {
        attached: (id) => this.appAccess?.attached(id) ?? [],
        allowed: (session, app) => this.own().tools.roleOf(session.id) !== null && (this.appAccess?.allowed(session, app) ?? false),
      },
    })
    this.appAccess = new (this.modules().apps.MiniappAccess)({
      texts: this.host.attachTexts,
      trustGate: (...a) => this.modules().projects.registry.trustGate(...a),
      hub: this.appsHub,
      store: this.host.store,
      session: (id) => {
        const m = this.host.meta.get(id)
        return m ? this.keyOf(m) : null
      },
      projects: () => this.host.store.projects.listProjects().map((p) => ({ id: p.id, name: p.name })),
      matchProjects: this.modules().projects.matchProjects,
      ...(opts?.toolListWaitMs !== undefined ? { toolListWaitMs: opts.toolListWaitMs } : {}),
    })
    this.appsHub.onCallProgress((p) => {
      if (this.host.meta.has(p.sessionId)) this.own().events.onEvent({ type: 'tool_output_delta', sessionId: p.sessionId, callId: p.callId, text: `${p.message}\n` })
    })
    rt.attachBrokerHost(this.brokerHost())
    this.own().assistantSlot.proposals.migrateApprovedMcpServers(rt).catch((err: unknown) => console.error(`[mini apps] moving approved MCP servers into root mini apps failed: ${errorMessage(err)}`))
  }

  appReach(sessionId: string, ref: MiniappRef): AppReach {
    const m = this.host.sessionOf(sessionId)
    if (!this.appsHub) return { reachable: false, reason: 'unavailable' }
    return this.appsHub.reach(this.keyOf(m), ref)
  }

  sessionAppsHub(): SessionMiniappsHub | null {
    return this.appsHub
  }

  namesMoved(): void {
    this.appAccess?.reload()
    this.appsHub?.names.reload()
  }

  recordAppView(e: Extract<NormalizedEvent, { type: 'app_view' }>): void {
    if (!this.host.meta.has(e.sessionId)) return
    this.own().events.onEvent(e)
  }

  rootAppsNotice(sessionId: string): string | null {
    const m = this.host.meta.get(sessionId)
    if (!m || !isAssistantKind(m.kind)) return null
    const settings = this.host.store.settings
    const key = `${ROOT_APPS_NOTICE_PREFIX}${sessionId}`
    if (settings.appSetting(key) !== null) return null
    settings.setAppSetting(key, '1')
    const book = parseJson(settings.appSetting(`${this.modules().apps.MINIAPP_NAMES_PREFIX}${sessionId}`))
    if (!isObj(book)) return null
    const attached = new Set((this.appAccess?.attached(sessionId) ?? []).map((x) => appKeyOf(x.ref)))
    const hadRootApp = Object.keys(book).some((k) => !k.startsWith(`${USER_APP_SCOPE}/`) && !attached.has(k))
    return hadRootApp ? this.host.sessionTexts.rootApps : null
  }

  appsFor(m: Pick<SessionInfo, 'id' | 'kind' | 'projectId' | 'appId'>): SessionApps | undefined {
    return this.appsHub?.attach(this.keyOf(m)) ?? undefined
  }

  private keyOf(m: Pick<SessionInfo, 'id' | 'kind' | 'projectId' | 'appId'>): MiniappSessionKey {
    const only = this.isAppAgentSession(m) && m.appId ? { projectId: m.projectId, appId: m.appId } : this.inheritedOnly(m.id)
    return { id: m.id, kind: m.kind, projectId: m.projectId, ...(only ? { only } : {}) }
  }

  private inheritedOnly(sessionId: string): MiniappRef | undefined {
    return OnlyMiniapp.safeParse(tryParseJson(this.host.store.settings.appSetting(onlyMiniappKey(sessionId)) ?? '')).data
  }

  inheritOnly(sessionId: string, from: Readonly<SessionInfo> | undefined): void {
    const only = from && this.keyOf(from).only
    if (only) this.host.store.settings.setAppSetting(onlyMiniappKey(sessionId), JSON.stringify(only))
  }

  forgetStart(sessionId: string): void {
    this.startTexts.forget(sessionId)
    this.lateTexts.forget(sessionId)
    this.host.store.settings.deleteAppSetting(onlyMiniappKey(sessionId))
  }

  isAppAgentSession(m: Pick<SessionInfo, 'id' | 'kind' | 'projectId' | 'appId'>): boolean {
    return isAppAgent({ kind: m.kind, appId: m.appId ?? null, builder: wasBuilder(this.host.store.adoption.builders(), m) })
  }
}
