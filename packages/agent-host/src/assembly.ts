import { APP_VERSION, PROTOCOL_VERSION, type NormalizedEvent, type ToolName } from '@cc/protocol'
import type { AgentAdapter } from './adapters/contract.js'
import type { Store } from './dev-services/store.js'
import type { Drain } from './drain.js'
import { activityCounts, activityOf } from './idle.js'
import { PERSON } from './kernel/address.js'
import { later } from './kernel/later.js'
import type { LaunchEnv } from './lifecycle/launch-env.js'
import { createStopGate } from './lifecycle/stop-gate.js'
import { hubSelfId } from './links/self-id.js'
import { wire as wireApps, type HostApps } from './apps/index.js'
import { wire as wireMachines, type HostMachines } from './machines/index.js'
import { wire as wireMail, type SessionMail } from './mail/index.js'
import { wire as wirePreferences, type HostPreferences } from './preferences/index.js'
import { wire as wireProjects, type SessionProjects } from './projects/index.js'
import { windowHost, type WindowHost } from './rpc/host-runtime.js'
import { wire as wireSessions } from './sessions/index.js'
import type { SessionsDeps, SessionsModule } from './sessions/port.js'
import type { HostTerminal } from './terminal/index.js'
import { HOST_TEXTS } from './tools/host-texts.js'
import { MAIL_TEXTS } from './tools/mail-texts.js'
import { SessionTools } from './tools/session-tools.js'
import { bridgeAddress, viewPort } from './transport/keeper-control.js'
import { DEFAULT_ALLOWED_ORIGINS, parseAllowedOrigins } from './transport/server.js'
import { familyOf, installedCopyPath } from './os.js'
import { wire as wireUpdates, type HostUpdates } from './updates/index.js'
import { wire as wireUsage, type HostUsage } from './usage/index.js'
import type { MemoryProbe } from './memory-probe.js'

/** What the host is built with: the sessions module's own, as the MCP module (its words and tools) is plugged in here */
export type HostDeps = Omit<SessionsDeps<SessionTools>, 'texts' | 'tools' | 'modules'>

/** The host the assembly builds: the sessions module and the modules built over it, each under its name */
export type Host = SessionsModule<SessionTools> & {
  readonly projects: SessionProjects
  readonly usage: HostUsage
  readonly preferences: HostPreferences
  readonly updates: HostUpdates
  readonly machines: HostMachines
  readonly appsModule: HostApps
  readonly mail: SessionMail
}

/**
 * The sessions module, with the MCP module plugged in (design §10): its words for each module, and its tools over the ports. Then
 * the modules built over the sessions' parts, which the sessions reach in turn
 */
export function wireHost(deps: HostDeps): Host {
  const sessions: SessionsModule<SessionTools> = wireSessions({ ...deps, texts: HOST_TEXTS, tools: (host, ports) => new SessionTools(host, ports, () => modules), modules: () => modules })
  const { store, adapters } = deps
  const { hosts, table, toolRegistry } = sessions
  const projects = wireProjects({ host: hosts.projects, apps: () => modules.apps, files: { session: (sessionId) => table.meta.get(sessionId), store, emit: (e) => hosts.projects.emit(e) } })
  const modules: HostModules = {
    projects,
    usage: wireUsage({
      billingOf: (tool) => adapters.get(tool)?.cacheBilling ?? 'anthropic',
      usage: store.usage,
      accountOf: async (tool) => (await toolRegistry.accountFor(tool)).fingerprint ?? '',
      names: () => {
        const projects = new Map(store.projects.listProjects().map((x) => [x.id, x.name]))
        return { session: (id) => table.meta.get(id)?.name ?? store.trash.trashedSession(id)?.session.name, project: (id) => projects.get(id) }
      },
    }),
    preferences: wirePreferences({ host: hosts.preferences }),
    updates: wireUpdates({ host: hosts.updates }),
    machines: wireMachines({ host: hosts.machines, mail: () => modules.mail }),
    apps: wireApps({ host: hosts.apps, projects, mail: () => modules.mail }),
    mail: wireMail({ host: hosts.mail }),
  }
  return {
    ...sessions,
    projects: modules.projects,
    usage: modules.usage,
    preferences: modules.preferences,
    updates: modules.updates,
    machines: modules.machines,
    appsModule: modules.apps,
    mail: modules.mail,
  }
}

/** The modules the assembly builds over the sessions, whole: the sessions take what `SessionsModules` names of them */
export type HostModules = Pick<Host, 'projects' | 'usage' | 'preferences' | 'updates' | 'machines' | 'mail'> & { readonly apps: HostApps }

/** The values the host reads that are made after it (`SessionsDeps.late`): the assembly sets them, and a test sets what it has */
export function hostLater(): HostDeps['late'] {
  return {
    window: later('the window RPC'),
    reader: later('the linked machines reader'),
    machineList: later('the linked machines list'),
    versions: later('the agent CLI versions'),
  }
}

/** What the start hands the assembly (main.ts): what only it holds, made in the steps before the services */
export type AssembleDeps = {
  store: Store
  adapters: Map<ToolName, AgentAdapter>
  launch: LaunchEnv
  /** This build's commit, `dev` from source */
  build: string
  /** The WebSocket token, and the HTTP door's secret (M4 P-2) */
  token: string
  httpSecret: string
  /** The port asked for (`--port`), and the one listen took: unknown until then */
  port: number
  listening: () => number | undefined
  /** Where what the services say goes: held until the server exists, then through it (HO11, lifecycle/gate.ts) */
  events: (e: NormalizedEvent) => void
  screens: (frame: { terminalId: string; data?: string; exitCode?: number | null }) => void
  terminal: HostTerminal
  keeperOpts: HostDeps['keeperOpts']
  env: Record<string, string | undefined>
  /** The data folder (`CC_DATA_DIR`) and its themes folder, and the drain a stop waits on (drain.ts) */
  dataRoot: string
  themesFolder: string
  drain: Drain
}

/** The services the assembly makes, which the start starts and the shutdown stops */
export type Assembled = ReturnType<typeof assemble>

/** The services (`services`, lifecycle/start.ts): the modules, made over the sessions, and what each makes with what only the start holds */
export function assemble(deps: AssembleDeps) {
  const { store, adapters, launch, env } = deps
  const late = hostLater()
  const door = later<WindowHost>("the window's door")
  const mgr = wireHost({
    store,
    adapters,
    emit: deps.events,
    // The bridge of an adapter that cannot attach a tool in-process connects back through the host's address, known after listen
    endpoint: (sessionId) => bridgeAddress(launch.frontDoor, deps.listening(), deps.token, sessionId),
    keeperOpts: deps.keeperOpts,
    late,
    sleepAfterMs: env.CC_SLEEP_AFTER_MS,
  })
  mgr.tenure.restore()
  // A new project's default home is this machine's ~/Centralu (#515); wired here, never in tests
  mgr.projects.creation.home.set(() => mgr.projects.projectsHome())
  // The origin allow list's escape hatch: the rejection log states the value to put here. An app view's proxy uses the same list
  const allowedOrigins = parseAllowedOrigins(env.CC_HOST_ALLOWED_ORIGINS) ?? [...DEFAULT_ALLOWED_ORIGINS]
  // The external app runtime (M4 A, B): the apps, their views, the user-folder apps' adoption
  const apps = mgr.appsModule.runtime({
    store,
    dataRoot: deps.dataRoot,
    push: deps.events,
    sessions: mgr.apps,
    projects: mgr.projects.registry,
    views: { secret: deps.httpSecret, allowedOrigins, hostPort: () => viewPort(launch.frontDoor, deps.listening()), call: (method, params) => door.get().router.handle(method, params) },
  })
  // The mailbox (docs/plans/mailbox.md, M3a); its delivery starts once the host is ready
  const hostMailbox = mgr.mail.host({ store, sessions: { table: mgr.table, record: mgr.record, mail: mgr.mail, projects: mgr.projects, apps: mgr.apps, remote: mgr.remote, signIns: mgr.signIns }, hostId: hubSelfId(store), texts: MAIL_TEXTS, push: deps.events })
  // Terminal and command output can arrive before the server exists: a restarted one writes as it starts; the Run button's commands (#60) ride the same lane
  const { terminals, commandRuns } = deps.terminal.services(deps.screens)
  const activity = activityOf({ sessions: mgr.table, terminals, commandRuns })
  // The host's updates: its own, the agent CLIs', an agent's "Apply now"
  const hostUpdates = mgr.updates.host({
    store,
    adapters,
    push: deps.events,
    env,
    build: deps.build,
    startedBy: launch.startedBy,
    keeperSource: launch.keeperSource,
    installedCopy: installedCopyPath(),
    family: familyOf(),
    windows: () => door.get().server.clientCount,
    sessions: { table: mgr.table, processes: mgr.processes, sessionSettings: mgr.sessionSettings, toolQueries: mgr.toolQueries, hear: (listener) => mgr.hear(listener) },
    activity,
    drain: deps.drain,
  })
  late.versions.set(hostUpdates.agentVersions)
  // Custom themes are files in <data>/themes, watched so a hand edit shows up live (#312, themes.ts)
  const themes = mgr.preferences.themes(deps.themesFolder, () => deps.events({ type: 'themes_changed' }))
  return { mgr, apps, hostMailbox, terminals, commandRuns, hostUpdates, themes, activity, allowedOrigins, late: { ...late, door } }
}

/** What only the start holds for the links and the window's door: the computer's name, and how a request stops this host */
export type LinkDeps = {
  /** This computer's name as a linked machine shows who sent its session an instruction */
  selfName: () => string
  /** `host.stop` (`centralu serve --stop`); absent where it would only be started again */
  stopHost: ((o: { forUpdate: boolean }) => void) | undefined
  /** What `host.systemEnding` tells (#1970) */
  systemEnding: (cancelled: boolean) => void
  /** The memory probe a window reports to (#2792, memory-probe.ts) */
  memoryProbe: MemoryProbe
}

/** The links and the window's door (`links`, lifecycle/start.ts): the machines this host links, the hubs that link it, and the server */
export function link(host: Assembled, deps: AssembleDeps, o: LinkDeps) {
  const { mgr, apps, hostMailbox, hostUpdates, activity } = host
  const { store, launch } = deps
  const linked = mgr.machines.host({
    store,
    hub: { version: APP_VERSION, protocolVersion: PROTOCOL_VERSION, dev: deps.build === 'dev' },
    push: deps.events,
    terminal: deps.screens,
    log: (line) => console.error(line),
    selfName: o.selfName,
    callClient: (client, method, params, opts) => host.late.door.get().server.call(client, method, params, opts),
    call: (method, params) => host.late.door.get().router.handle(method, params),
    sessions: { remote: mgr.remote, layout: mgr.layout, texts: HOST_TEXTS.parts.sessionTexts, listedProject: mgr.projects.listedProject },
    mailSwitch: mgr.mail,
    onOfferAnswered: (hubs) => apps.backOn({ hubs, answered: () => hostMailbox.across.changed() }),
    tellPerson: (body, dedupeKey) => void hostMailbox.mailbox.notice(PERSON, { body, facts: {}, dedupeKey }),
    hubSettings: () => mgr.preferences.hubOffer(mgr.preferences.store),
    autoUpdate: () => hostUpdates.machinesFollow(),
  })
  const { hubs, reverseCalls, links } = linked
  // Mail across linked machines (#2067 items 2 and 3): the machines this host links, and the hubs that link it
  hostMailbox.linked({ reverse: reverseCalls, selfName: o.selfName, machines: links, parentOf: (id) => mgr.remote.linkedHost.remoteAgentParent(id), hubs, settings: store.settings })
  // A project's app used across the machines (#1938); a started agent works for its parent's project, from this hub's record of it
  apps.across({
    machines: links,
    hubs,
    reverse: reverseCalls,
    mailbox: hostMailbox.mailbox,
    hostId: hubSelfId(store),
    selfName: o.selfName,
    parentProject: (id) => mgr.table.sessionInfo(mgr.remote.linkedHost.remoteAgentParent(id) ?? '')?.projectId ?? null,
  })
  const door = windowHost({
    members: { apps: mgr.apps, archive: mgr.archive, assistantSlot: mgr.assistantSlot, cards: mgr.cards, context: mgr.context, externals: mgr.externals, handoffs: mgr.handoffs, inputs: mgr.inputs, layout: mgr.layout, processes: mgr.processes, record: mgr.record, remote: mgr.remote, sessionSettings: mgr.sessionSettings, starts: mgr.starts, table: mgr.table, toolQueries: mgr.toolQueries, toolRegistry: mgr.toolRegistry, tools: mgr.tools, turnContinue: mgr.turnContinue, worktree: mgr.worktree, appsModule: mgr.appsModule, mail: mgr.mail, projects: mgr.projects, usage: mgr.usage, preferences: mgr.preferences },
    adapters: deps.adapters,
    services: {
      signIns: mgr.signIns,
      // A deleted project gives back the user-folder app it had become (#1204), and what a delete may do to the folder (#1301)
      settleDeletedProjects: () => apps.adoption.settle(),
      deleteOutlook: (projectId) => apps.adoption.outlook(projectId),
      themes: host.themes,
      terminals: host.terminals,
      updates: hostUpdates.updates,
      agentVersions: hostUpdates.agentVersions,
      sleeper: mgr.sleeper,
      commands: host.commandRuns,
      externalApps: apps.externalApps,
      views: apps.views,
      inlineViews: apps.inlineViews,
      machines: links,
      stopHost: o.stopHost,
      // `host.stop {ifIdle}`: the check and the refusal of new calls in one step (#1224, lifecycle/stop-gate.ts)
      stopGate: launch.startedByServe && !launch.underKeeper ? createStopGate({ drain: deps.drain, activity: () => activityCounts(activity()) }) : undefined,
      systemEnding: o.systemEnding,
      activity: () => activityCounts(activity()),
      updateApply: hostUpdates.apply,
      hubs,
      mailAcross: hostMailbox.across,
      // This machine's project apps used by its hub's sessions (#1938)
      appsAcross: apps.machineCalls,
      mailPerson: hostMailbox.person,
      memoryProbe: o.memoryProbe,
    },
    store,
    emit: deps.events,
    links,
    drain: deps.drain,
    launch,
    server: {
      port: deps.port,
      token: deps.token,
      allowedOrigins: host.allowedOrigins,
      // Every HTTP route sits behind this secret (transport/http.ts)
      http: { secret: deps.httpSecret, routes: apps.views.routes },
      // Which build this is and where it came from, in every hello_ok (#280, keeper-link.ts)
      build: hostUpdates.build,
      // The turns this host continued after an update cut them, for a linked hub's callers (#1618)
      updateContinued: () => mgr.tenure.updateContinued(),
    },
    updateAtRest: () => hostUpdates.updateAtRest(),
    // A closed window's pinned views wait for a claim (#392), its folders are not watched (#842), its relaunch answer is in (#665), its hub is away (#550)
    clientGone: (client) => {
      apps.views.holderGone(client)
      mgr.projects.files.forgetWatchHolder(client)
      hostUpdates.apply.clientGone(client)
      hubs.gone(client)
    },
  })
  host.late.door.set(door)
  // The Assistant reaches every linked machine's sessions (#82 phase 4), reads the list Settings shows (#1220), and the window's own calls (#1219)
  host.late.reader.set(linked.reader)
  host.late.machineList.set(() => links.list())
  host.late.window.set((method, params) => door.router.handle(method, params))
  return { links, ...door }
}
