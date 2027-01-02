import { APP_VERSION, MIN_SUPPORTED_VERSION, PROTOCOL_VERSION, linksReport, type NormalizedEvent, type ToolName } from '@cc/protocol'
import type { AgentAdapter } from './adapters/contract.js'
import { sweepSecrets } from './dev-services/secret-files.js'
import type { Store } from './dev-services/store.js'
import type { Drain } from './drain.js'
import type { HostToken } from './elevation.js'
import { activityCounts, activityOf } from './idle.js'
import { PERSON } from './kernel/address.js'
import { later } from './kernel/later.js'
import type { LaunchEnv } from './lifecycle/launch-env.js'
import { createStopGate } from './lifecycle/stop-gate.js'
import { wireOwnAgents } from './adapters/own/index.js'
import { signInsRunning, stopSignIns } from './tool-sign-ins.js'
import { hubSelfId } from './links/self-id.js'
import { windowHost, type WindowHost } from './rpc/host-runtime.js'
import type { HostTerminal } from './terminal/index.js'
import { wire as wireReports } from './reports/index.js'
import { MAIL_TEXTS } from './tools/mail-texts.js'
import { bridgeAddress } from './transport/keeper-control.js'
import { DEFAULT_ALLOWED_ORIGINS, parseAllowedOrigins } from './transport/server.js'
import { familyOf, installedCopyPath } from './os.js'
import { hostLater, wireMiniapps, wireHost, type HostDeps } from './wire-host.js'

export type AssembleDeps = {
  store: Store
  adapters: Map<ToolName, AgentAdapter>
  launch: LaunchEnv
  build: string
  token: string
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
  const ownAgents = wireOwnAgents(store.settings, adapters, () => deps.events({ type: 'agents_changed' }))
  const late = hostLater()
  const door = later<WindowHost>("the window's door")
  const mgr = wireHost({
    store,
    adapters,
    emit: deps.events,
    endpoint: (sessionId) => bridgeAddress(deps.listening(), deps.token, sessionId),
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
    views: { allowedOrigins, hostPort: () => deps.listening() ?? null, call: (method, params) => door.get().router.handle(method, params) },
  })
  const hooks = wireMiniapps(mgr, apps, late)
  const hostMailbox = mgr.mail.host({ store, sessions: { table: mgr.table, record: mgr.record, mail: mgr.mail, projects: mgr.projects, apps: mgr.apps, remote: mgr.remote, signIns: mgr.signIns, children: mgr.children, archive: mgr.archive }, hostId: hubSelfId(store), texts: MAIL_TEXTS, push: deps.events, sweepSecrets })
  const reports = wireReports({
    page: mgr.appsModule.opaquePage,
    printPage: mgr.appsModule.printPage,
    dataRoot: deps.dataRoot,
    links: store.reportLinks,
    liveSession: (id) => mgr.record.projectOf(id) !== null,
    sessionProject: (id) => mgr.record.projectOf(id),
    repliesName: (id, written) => mgr.record.repliesName(id, written, linksReport),
    mailsLink: hostMailbox.sent.linksReport,
    writtenPath: (id, written) => mgr.record.writtenPath(id, written),
    allowedOrigins,
    hostPort: () => deps.listening() ?? null,
    changed: () => deps.events({ type: 'reports_changed' }),
    call: (method, params) => door.get().router.handle(method, params),
  })
  const noteLinks = (sessionId: string, text: string) => reports.noteLinks(sessionId, text)
  mgr.record.replies.set(noteLinks)
  hostMailbox.sent.hear(noteLinks)
  const { terminals, commandRuns } = deps.terminal.services(deps.screens)
  const signIns = {
    liveCount: () => signInsRunning(adapters),
    stop: () => {
      mgr.signIns.close()
      return stopSignIns(adapters)
    },
  }
  const activity = activityOf({ sessions: mgr.table, terminals, commandRuns, signIns })
  const hostUpdates = mgr.updates.host({
    store,
    preferences: mgr.preferences.store,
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
    sessions: { signIns: mgr.signIns, table: mgr.table, processes: mgr.processes, sessionSettings: mgr.sessionSettings, hear: (listener) => mgr.hear(listener) },
    activity,
    drain: deps.drain,
  })
  late.versions.set(hostUpdates.agentVersions)
  const themes = mgr.preferences.themes(deps.themesFolder, () => deps.events({ type: 'themes_changed' }))
  return { mgr, ownAgents, apps, hooks, hostMailbox, terminals, commandRuns, hostUpdates, themes, reports, signIns, activity, allowedOrigins, late: { ...late, door } }
}

export type LinkDeps = {
  selfName: () => string
  stopHost: ((o: { forUpdate: boolean }) => void) | undefined
  systemEnding: (cancelled: boolean) => void
  pathKnown: Promise<unknown>
  hostToken: Promise<HostToken>
}

export function link(host: Assembled, deps: AssembleDeps, o: LinkDeps) {
  const { mgr, apps, hostMailbox, hostUpdates, activity } = host
  const { store, launch } = deps
  const linked = mgr.machines.host({
    store,
    hub: { version: APP_VERSION, protocolVersion: PROTOCOL_VERSION, dev: deps.build === 'dev', oldest: MIN_SUPPORTED_VERSION },
    push: deps.events,
    terminal: deps.screens,
    log: (line) => console.error(line),
    selfName: o.selfName,
    callClient: (client, method, params, opts) => host.late.door.get().server.call(client, method, params, opts),
    call: (method, params) => host.late.door.get().router.handle(method, params),
    sessions: { remote: mgr.remote, layout: mgr.layout, texts: mgr.sessionTexts, listedProject: mgr.projects.listedProject },
    onOfferAnswered: (hubs) => apps.backOn({ hubs, answered: () => hostMailbox.across.changed() }),
    tellPerson: (body, dedupeKey) => void hostMailbox.mailbox.notice(PERSON, { body, facts: {}, dedupeKey }),
    hubSettings: () => mgr.preferences.hubOffer(mgr.preferences.store),
    mailParty: hostMailbox.party,
    autoUpdate: () => hostUpdates.machinesFollow(),
  })
  const { hubs, reverseCalls, links } = linked
  links.load()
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
      ownAgents: host.ownAgents,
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
      schedules: hostMailbox.schedules,
    },
    pathKnown: o.pathKnown,
    store,
    emit: deps.events,
    links,
    drain: deps.drain,
    launch,
    hostToken: o.hostToken,
    server: {
      port: deps.port,
      token: deps.token,
      allowedOrigins: host.allowedOrigins,
      http: { page: async (key, path) => (await apps.views.page(key, path)) ?? host.reports.page(key, path) },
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
