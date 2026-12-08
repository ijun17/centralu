import { wire as wireSessions } from './sessions/index.js'
import type { SessionsDeps, SessionsModule, SessionsModules } from './sessions/port.js'
import { wire as wireProjects, type SessionProjects } from './projects/index.js'
import { wire as wireUsage, type HostUsage } from './usage/index.js'
import { wire as wirePreferences, type HostPreferences, type UiPreferenceStore } from './preferences/index.js'
import { wire as wireUpdates, type HostUpdates, type UpdatesAsked } from './updates/index.js'
import { wire as wireMachines, type HostMachines } from './machines/index.js'
import { wire as wireApps, type HostApps } from './apps/index.js'
import { wire as wireMail, type SessionMail } from './mail/index.js'
import { SessionTools } from './tools/session-tools.js'
import { START_TEXTS } from './tools/start-texts.js'
import { REMOTE_START_TEXTS } from './tools/remote-texts.js'
import { ARCHIVE_TEXTS } from './tools/centralu/archive.js'
import { MACHINE_TEXTS } from './tools/centralu/machines.js'
import { APP_UPKEEP_ALL_TEXTS, HOUSEKEEPING_TEXTS, PREFERENCES_ALL_TEXTS, TRUST_TEXTS } from './tools/centralu/texts.js'
import { COMPACT_TEXTS } from './tools/compact-texts.js'
import { SESSION_TEXTS } from './tools/session-texts.js'
import { PROJECT_CREATION_TEXTS, PROJECT_LOOKUP_TEXTS, REGISTRY_TEXTS } from './tools/project-texts.js'
import { APP_CALL_TEXTS, APP_CHECK_TEXTS, ATTACH_TEXTS, RUN_STATUS_SPEC } from './tools/app-call-texts.js'
import { LOCAL_PORTS_TEXTS, MAIL_SESSION_TEXTS, UPDATES_ASKED_TEXTS } from './tools/seat-texts.js'

/** What the host is built with: the sessions module's own, as the MCP module (its words and tools) is plugged in here */
export type HostDeps = Omit<SessionsDeps<SessionTools>, 'texts' | 'tools' | 'modules'>

/** The host the assembly builds: the sessions module and the modules built over it, each under its name */
export type Host = SessionsModule<SessionTools> & {
  readonly projects: SessionProjects
  readonly usage: HostUsage
  readonly preferences: HostPreferences
  /** The screen's preferences and workspace layout (ui-preferences.ts) */
  readonly prefs: UiPreferenceStore
  readonly updatesModule: HostUpdates
  /** An agent's update_centralu: check, install and apply, behind its preset and the person's card (updates-asked.ts) */
  readonly updatesAsked: UpdatesAsked
  readonly machines: HostMachines
  readonly appsModule: HostApps
  readonly mail: SessionMail
}

/**
 * The sessions module, with the MCP module plugged in (design §10): its words for each module, and its tools over the ports. Then
 * the modules built over the sessions' parts, which the sessions reach in turn
 */
export function wireHost(deps: HostDeps): Host {
  const sessions: SessionsModule<SessionTools> = wireSessions({
    ...deps,
    texts: {
      parts: {
        startTexts: START_TEXTS,
        remoteTexts: REMOTE_START_TEXTS,
        sessionTexts: SESSION_TEXTS,
        projectLookupTexts: PROJECT_LOOKUP_TEXTS,
        creationTexts: PROJECT_CREATION_TEXTS,
        registryTexts: REGISTRY_TEXTS,
        updatesTexts: UPDATES_ASKED_TEXTS,
        mailSessionTexts: MAIL_SESSION_TEXTS,
        localPortsTexts: LOCAL_PORTS_TEXTS,
        appCallTexts: APP_CALL_TEXTS,
        attachTexts: ATTACH_TEXTS,
        appCheckTexts: APP_CHECK_TEXTS,
        runStatusSpec: RUN_STATUS_SPEC,
        archiveTexts: ARCHIVE_TEXTS,
        trustTexts: TRUST_TEXTS,
        appUpkeepTexts: APP_UPKEEP_ALL_TEXTS,
        preferencesTexts: PREFERENCES_ALL_TEXTS,
        machineTexts: MACHINE_TEXTS,
      },
      housekeeping: HOUSEKEEPING_TEXTS,
      compact: COMPACT_TEXTS,
    },
    tools: (parts, ports) => new SessionTools(parts, ports),
    modules: () => modules,
  })
  const { store, adapters } = deps
  const { parts, table, toolRegistry } = sessions
  const modules: SessionsModules = {
    projects: wireProjects({ host: parts, files: { session: (sessionId) => table.meta.get(sessionId), store, emit: (e) => parts.emit(e) } }),
    usage: wireUsage({
      billingOf: (tool) => adapters.get(tool)?.cacheBilling ?? 'anthropic',
      usage: store.usage,
      accountOf: async (tool) => (await toolRegistry.accountFor(tool)).fingerprint ?? '',
      names: () => {
        const projects = new Map(store.projects.listProjects().map((x) => [x.id, x.name]))
        return { session: (id) => table.meta.get(id)?.name ?? store.trash.trashedSession(id)?.session.name, project: (id) => projects.get(id) }
      },
    }),
    preferences: wirePreferences({ host: parts }),
    updates: wireUpdates({ host: parts }),
    machines: wireMachines({ host: parts }),
    apps: wireApps({ host: parts }),
    mail: wireMail({ host: parts }),
  }
  return Object.assign(sessions, {
    projects: modules.projects,
    usage: modules.usage,
    preferences: modules.preferences,
    prefs: modules.preferences.store,
    updatesModule: modules.updates,
    updatesAsked: modules.updates.asked,
    machines: modules.machines,
    appsModule: modules.apps,
    mail: modules.mail,
  })
}
