import { appKeyOf } from '@cc/protocol'
import { wire as wireMiniappHooks, type MiniappHooks } from './miniapps/hooks/index.js'
import { later } from './kernel/later.js'
import { HOST_TEXTS } from './tools/host-texts.js'
import { wire as wireApps, type HostMiniapps } from './miniapps/index.js'
import { wire as wireMachines, type HostMachines } from './machines/index.js'
import { wire as wireMail, type SessionMail } from './mail/index.js'
import { wire as wirePreferences, type HostPreferences } from './preferences/index.js'
import { wire as wireProjects, type SessionProjects } from './projects/index.js'
import { wire as wireSessions } from './sessions/index.js'
import type { SessionsDeps, SessionsModule } from './sessions/port.js'
import { wire as wireUpdates, type HostUpdates } from './updates/index.js'
import { wire as wireUsage, type HostUsage } from './usage/index.js'
import { SessionTools } from './tools/session-tools.js'

export type HostDeps = Omit<SessionsDeps<SessionTools>, 'texts' | 'tools' | 'modules'>

export type Host = SessionsModule<SessionTools> & {
  readonly projects: SessionProjects
  readonly usage: HostUsage
  readonly preferences: HostPreferences
  readonly updates: HostUpdates
  readonly machines: HostMachines
  readonly appsModule: HostMiniapps
  readonly mail: SessionMail
}

export function wireHost(deps: HostDeps): Host {
  const sessions: SessionsModule<SessionTools> = wireSessions({ ...deps, texts: HOST_TEXTS, tools: (host, own, ports) => new SessionTools(host, own, ports, () => modules), modules: () => modules })
  const { store, adapters, late } = deps
  const { apps, archive, cards, emit, events, launches, table, tenure, toolRegistry, window } = sessions
  const { meta } = table
  const { askChange } = cards
  const texts = HOST_TEXTS.modules
  const projects = wireProjects({
    host: {
      store,
      meta,
      writeSession: table.writeSession,
      emit,
      onEvent: (...a) => events.onEvent(...a),
      hostCards: cards.hostCards,
      askChange,
      window,
      levelsAllowed: sessions.levelsAllowed,
      merges: sessions.merges,
      worktreeRoot: sessions.worktree.root,
      get linkedReader() {
        return late.reader.peek() ?? null
      },
      defaultToolFor: (...a) => toolRegistry.defaultToolFor(...a),
      refreshLaunchSettings: (...a) => launches.refreshLaunchSettings(...a),
      trashWithProject: (sessionId) => archive.trash.trashWithProject(sessionId),
      appNamesMoved: () => apps.namesMoved(),
      appSessionMoved: (sessionId, projectId) => apps.appsHub?.sessionMoved(sessionId, projectId),
      forgetProjectApps: (projectId) => apps.appsHub?.rt.forgetProject(projectId),
      endSchedules: (projectId) => modules.mail.view.hooks.peek()?.projectGone?.(projectId),
      creationTexts: texts.creationTexts,
      registryTexts: texts.registryTexts,
      trustTexts: texts.trustTexts,
    },
    apps: () => modules.apps,
    files: { session: (sessionId) => meta.get(sessionId), store, emit },
  })
  const modules: HostModules = {
    projects,
    usage: wireUsage({
      billingOf: (tool) => adapters.get(tool)?.cacheBilling,
      usage: store.usage,
      accountOf: async (tool) => (await toolRegistry.accountFor(tool)).fingerprint ?? '',
      names: () => {
        const projects = new Map(store.projects.listProjects().map((x) => [x.id, x.name]))
        return { session: (id) => table.meta.get(id)?.name ?? store.trash.trashedSession(id)?.session.name, project: (id) => projects.get(id) }
      },
    }),
    preferences: wirePreferences({
      host: {
        store,
        emit,
        askChange,
        window,
        levelsAllowed: sessions.levelsAllowed,
        turnContinue: sessions.turnContinue,
        preferencesTexts: texts.preferencesTexts,
      },
    }),
    updates: wireUpdates({ host: { meta, apps, updatesTexts: texts.updatesTexts } }),
    machines: wireMachines({ host: { askChange, machineTexts: texts.machineTexts }, mail: () => modules.mail }),
    apps: wireApps({
      host: {
        store,
        adapters,
        meta,
        window,
        get appsHub() {
          return apps.appsHub
        },
        isAppAgentSession: (m) => apps.isAppAgentSession(m),
        listSessions: () => table.listSessions(),
        labelOf: (s) => sessions.record.labelOf(s),
        detect: (adapter) => toolRegistry.detect(adapter),
        createSession: (params) => sessions.starts.createSession(params),
        rename: (sessionId, name) => sessions.sessionSettings.rename(sessionId, name),
        archive: (sessionId) => archive.archive(sessionId),
        appCheckTexts: texts.appCheckTexts,
        appUpkeepTexts: texts.appUpkeepTexts,
        archiveTexts: texts.archiveTexts,
      },
      projects,
      mail: () => modules.mail,
    }),
    mail: wireMail({
      host: {
        adapters,
        meta,
        handles: table.handles,
        events,
        tools: sessions.tools,
        selfCompaction: sessions.context.selfCompaction,
        turnContinue: sessions.turnContinue,
        get closing() {
          return tenure.disposing
        },
        linkedChild: (sessionId) => sessions.remote.remoteAgents.named(sessionId),
        mailSessionTexts: texts.mailSessionTexts,
      },
    }),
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

export type HostModules = Pick<Host, 'projects' | 'usage' | 'preferences' | 'updates' | 'machines' | 'mail'> & { readonly apps: HostMiniapps }

export function wireMiniapps(host: Host, { externalApps, usedIn }: Pick<ReturnType<HostMiniapps['runtime']>, 'externalApps' | 'usedIn'>, late: HostDeps['late']): MiniappHooks {
  const hooks = wireMiniappHooks({ miniapps: externalApps, usedIn })
  late.hooks.set(hooks)
  usedIn.onChanged(({ miniapp, removed }) => host.apps.startTexts.withdraw(appKeyOf(miniapp), removed, hooks.offText))
  host.apps.startTexts.followTrust(hooks.offText)
  return hooks
}

export function hostLater(): HostDeps['late'] {
  return {
    window: later('the window RPC'),
    reader: later('the linked machines reader'),
    machineList: later('the linked machines list'),
    versions: later('the agent CLI versions'),
    hooks: later('the mini app hooks'),
  }
}
