import { APP_VERSION, PROTOCOL_VERSION, appKeyOf, type NormalizedEvent, type ToolName } from '@cc/protocol'
import type { AgentAdapter } from './adapters/contract.js'
import { wire as wireAddonHooks } from './addons/hooks/index.js'
import type { Store } from './dev-services/store.js'
import type { Drain } from './drain.js'
import { activityCounts, activityOf } from './idle.js'
import { PERSON } from './kernel/address.js'
import { later } from './kernel/later.js'
import type { LaunchEnv } from './lifecycle/launch-env.js'
import { createStopGate } from './lifecycle/stop-gate.js'
import { hubSelfId } from './links/self-id.js'
import { windowHost, type WindowHost } from './rpc/host-runtime.js'
import type { HostTerminal } from './terminal/index.js'
import { MAIL_TEXTS } from './tools/mail-texts.js'
import { bridgeAddress, viewPort } from './transport/keeper-control.js'
import { DEFAULT_ALLOWED_ORIGINS, parseAllowedOrigins } from './transport/server.js'
import { familyOf, installedCopyPath } from './os.js'
import { hostLater, wireHost, type HostDeps } from './wire-host.js'

export type AssembleDeps = {
  store: Store
  adapters: Map<ToolName, AgentAdapter>
  launch: LaunchEnv
  build: string
  token: string
  httpSecret: string
  port: number
  listening: () => number | undefined
  events: (e: NormalizedEvent) => void
  screens: (frame: { terminalId: string; data?: string; exitCode?: number | null }) => void
  terminal: HostTerminal
  keeperOpts: HostDeps['keeperOpts']
  env: Record<string, string | undefined>
  dataRoot: string
  themesFolder: string
  drain: Drain
}

export type Assembled = ReturnType<typeof assemble>

export function assemble(deps: AssembleDeps) {
  const { store, adapters, launch, env } = deps
  const late = hostLater()
  const door = later<WindowHost>("the window's door")
  const mgr = wireHost({
    store,
    adapters,
    emit: deps.events,
    endpoint: (sessionId) => bridgeAddress(launch.frontDoor, deps.listening(), deps.token, sessionId),
    keeperOpts: deps.keeperOpts,
    late,
    sleepAfterMs: env.CC_SLEEP_AFTER_MS,
  })
  mgr.tenure.restore()
  mgr.projects.creation.home.set(() => mgr.projects.projectsHome())
  const allowedOrigins = parseAllowedOrigins(env.CC_HOST_ALLOWED_ORIGINS) ?? [...DEFAULT_ALLOWED_ORIGINS]
  const apps = mgr.appsModule.runtime({
    store,
    dataRoot: deps.dataRoot,
    push: deps.events,
    sessions: mgr.apps,
    projects: mgr.projects.registry,
    data: mgr.appsModule.sessions,
    views: { secret: deps.httpSecret, allowedOrigins, hostPort: () => viewPort(launch.frontDoor, deps.listening()), call: (method, params) => door.get().router.handle(method, params) },
  })
  const addonHooks = wireAddonHooks({ addons: apps.externalApps, usedIn: apps.usedIn })
  late.hooks.set(addonHooks.fire)
  apps.usedIn.onChanged(({ addon, removed }) => mgr.addonStartTexts.withdraw(appKeyOf(addon), removed, addonHooks.offText))
  const reports = mgr.appsModule.reports({
    dataRoot: deps.dataRoot,
    links: store.reportLinks,
    liveSession: (id) => mgr.record.projectOf(id) !== null,
    sessionProject: (id) => mgr.record.projectOf(id),
    repliesName: (id, written) => mgr.record.repliesName(id, written),
    writtenPath: (id, written) => mgr.record.writtenPath(id, written),
    allowedOrigins,
    hostPort: () => viewPort(launch.frontDoor, deps.listening()),
    secret: deps.httpSecret,
    changed: () => deps.events({ type: 'reports_changed' }),
    call: (method, params) => door.get().router.handle(method, params),
  })
  mgr.record.replies.set((sessionId, text) => reports.noteReply(sessionId, text))
  const hostMailbox = mgr.mail.host({ store, sessions: { table: mgr.table, record: mgr.record, mail: mgr.mail, projects: mgr.projects, apps: mgr.apps, remote: mgr.remote, signIns: mgr.signIns }, hostId: hubSelfId(store), texts: MAIL_TEXTS, push: deps.events })
  const { terminals, commandRuns } = deps.terminal.services(deps.screens)
  const activity = activityOf({ sessions: mgr.table, terminals, commandRuns })
  const hostUpdates = mgr.updates.host({
    store,
    adapters,
    push: deps.events,
    env,
    build: deps.build,
    startedBy: launch.startedBy,
    keeperSource: launch.keeperSource,
    installedCopy: installedCopyPath(),
    dataRoot: deps.dataRoot,
    runPastHost: deps.terminal.runPastHost,
    tellAssistant: (text, dedupeKey) => mgr.mail.view.hooks.peek()?.tellAssistant?.(text, dedupeKey),
    family: familyOf(),
    windows: () => door.get().server.clientCount,
    sessions: { table: mgr.table, processes: mgr.processes, sessionSettings: mgr.sessionSettings, hear: (listener) => mgr.hear(listener) },
    activity,
    drain: deps.drain,
  })
  late.versions.set(hostUpdates.agentVersions)
  const themes = mgr.preferences.themes(deps.themesFolder, () => deps.events({ type: 'themes_changed' }))
  return { mgr, apps, hostMailbox, terminals, commandRuns, hostUpdates, themes, reports, activity, allowedOrigins, late: { ...late, door } }
}

export type LinkDeps = {
  selfName: () => string
  stopHost: ((o: { forUpdate: boolean }) => void) | undefined
  systemEnding: (cancelled: boolean) => void
}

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
    sessions: { remote: mgr.remote, layout: mgr.layout, texts: mgr.sessionTexts, listedProject: mgr.projects.listedProject },
    mailSwitch: mgr.mail,
    onOfferAnswered: (hubs) => apps.backOn({ hubs, answered: () => hostMailbox.across.changed() }),
    tellPerson: (body, dedupeKey) => void hostMailbox.mailbox.notice(PERSON, { body, facts: {}, dedupeKey }),
    hubSettings: () => mgr.preferences.hubOffer(mgr.preferences.store),
    autoUpdate: () => hostUpdates.machinesFollow(),
  })
  const { hubs, reverseCalls, links } = linked
  hostMailbox.linked({ reverse: reverseCalls, selfName: o.selfName, machines: links, parentOf: (id) => mgr.remote.linkedHost.remoteAgentParent(id), hubs, settings: store.settings })
  apps.across({
    machines: links,
    hubs,
    reverse: reverseCalls,
    mailbox: hostMailbox.mailbox,
    mailAcross: hostMailbox.across,
    hostId: hubSelfId(store),
    selfName: o.selfName,
    parentProject: (id) => mgr.table.sessionInfo(mgr.remote.linkedHost.remoteAgentParent(id) ?? '')?.projectId ?? null,
  })
  const door = windowHost({
    members: mgr,
    adapters: deps.adapters,
    services: {
      signIns: mgr.signIns,
      settleDeletedProjects: () => apps.adoption.settle(),
      deleteOutlook: (projectId) => apps.adoption.outlook(projectId),
      themes: host.themes,
      reports: host.reports,
      terminals: host.terminals,
      updates: hostUpdates.updates,
      agentVersions: hostUpdates.agentVersions,
      sleeper: mgr.sleeper,
      commands: host.commandRuns,
      externalApps: apps.externalApps,
      usedIn: apps.usedIn,
      views: apps.views,
      inlineViews: apps.inlineViews,
      machines: links,
      stopHost: o.stopHost,
      stopGate: launch.startedByServe && !launch.underKeeper ? createStopGate({ drain: deps.drain, activity: () => activityCounts(activity()) }) : undefined,
      systemEnding: o.systemEnding,
      activity: () => activityCounts(activity()),
      updateApply: hostUpdates.apply,
      hubs,
      mailAcross: hostMailbox.across,
      appsAcross: apps.machineCalls,
      mailPerson: hostMailbox.person,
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
      http: { secret: deps.httpSecret, routes: [...apps.views.routes, ...host.reports.routes] },
      build: hostUpdates.build,
      updateContinued: () => mgr.tenure.updateContinued(),
    },
    updateAtRest: () => hostUpdates.updateAtRest(),
    clientGone: (client) => {
      apps.views.holderGone(client)
      mgr.projects.files.forgetWatchHolder(client)
      hostUpdates.apply.clientGone(client)
      hubs.gone(client)
    },
  })
  host.late.door.set(door)
  host.late.reader.set(linked.reader)
  host.late.machineList.set(() => links.list())
  host.late.window.set((method, params) => door.router.handle(method, params))
  return { links, ...door }
}
