import type { LinkedAppNoticeParams } from '@cc/protocol'
import type { LinkedAppCalls } from './linked-app-calls.js'
import type { AppAccess, writeAppOff } from './app-access.js'
import type { RUN_STATUS_TOOL } from './app-call-bounds.js'
import type { FindApp, onMachine } from './app-lookup.js'
import type { AppSessions, AppSessionsHost, AppsMail } from './app-sessions.js'
import type { AppUpkeepFlow, AppUpkeepFlowHost, AppsProjects } from './app-upkeep-flow.js'
import type { proposedMcpServerNameError } from './contract.js'
import type { appPlaces, ExternalApps, insideProjectRefusal, offRefusal } from './external/runtime.js'
import type { appsNotAsked, LINKED_FRESH_MS, LinkedApps } from './linked-apps.js'
import type { OriginPorts } from './origin-ports.js'
import type { APP_NAMES_PREFIX, namedApp, SessionAppsHub } from './session-apps.js'
import type { atAdoptedFolder, UserAppAdoption } from './user-app-adoption.js'
import type { ViewHost } from './view-host.js'
import type { appsRuntime } from './host-runtime.js'

export type { AppCallTexts } from './app-results.js'
export type { AppCheckTexts } from './app-sessions.js'
export type { AppPlaces } from './external/discovery.js'
export type { AppRef } from './view-host.js'
export type { AppSessionKey, LinkedApprove } from './session-apps.js'
export type { AppUpkeepAnswer, AppUpkeepMethod, AppUpkeepTexts } from './app-upkeep-flow.js'
export type { AttachRefused, AttachTexts, NotAttachable } from './app-access.js'
export type { BrokerHost } from './external/desk.js'
export type { InlineViews } from './inline-views.js'
export type { LinkedAppCalls } from './linked-app-calls.js'

/** This machine's project apps a hub's sessions use (#1938, docs/plans/remote-hub.md §13), and a hub's app's notice to a session here that called it */
export type AppsAcrossDoor = { calls: Pick<LinkedAppCalls, 'list' | 'call' | 'cancel'>; notice(hub: { id: string; name: string }, p: LinkedAppNoticeParams): Promise<void> }
export type { LookupTexts } from './app-lookup.js'
export type { PortBook } from './origin-ports.js'
export type { RuntimeTiming } from './external/runtime-types.js'
export type { AppAccess, AppSessions, AppSessionsHost, AppUpkeepFlow, AppUpkeepFlowHost, ExternalApps, LinkedApps, OriginPorts, SessionAppsHub, UserAppAdoption, ViewHost }

/** What `wire()` is handed: the manager, as the app sessions and the app upkeep commands reach it */
export type AppsDeps = {
  readonly host: AppSessionsHost & AppUpkeepFlowHost
  /** The projects module's port: the projects are wired before the apps */
  readonly projects: AppsProjects
  /** The mail module's port, read when used: mail is wired after the apps */
  readonly mail: () => AppsMail
}

/**
 * The apps as the host takes them (docs/architecture.md §2), built once by `wire()`: the sessions an app owns and the Assistant's
 * app upkeep commands, what the assembly builds the external app runtime, the view host and the links' app parts with, and the
 * rules and lookups of apps the other modules apply
 */
export type HostApps = {
  readonly sessions: AppSessions
  readonly upkeep: AppUpkeepFlow
  readonly appPlaces: typeof appPlaces
  readonly insideProjectRefusal: typeof insideProjectRefusal
  readonly offRefusal: typeof offRefusal
  readonly LINKED_FRESH_MS: typeof LINKED_FRESH_MS
  readonly appsNotAsked: typeof appsNotAsked
  readonly atAdoptedFolder: typeof atAdoptedFolder
  readonly AppAccess: typeof AppAccess
  readonly writeAppOff: typeof writeAppOff
  readonly SessionAppsHub: typeof SessionAppsHub
  readonly APP_NAMES_PREFIX: typeof APP_NAMES_PREFIX
  readonly namedApp: typeof namedApp
  readonly findApp: FindApp
  readonly onMachine: typeof onMachine
  readonly proposedMcpServerNameError: typeof proposedMcpServerNameError
  readonly RUN_STATUS_TOOL: typeof RUN_STATUS_TOOL
  /** The host's app runtime, made once by the assembly: the apps, their views, adoption and the apps across machines */
  readonly runtime: typeof appsRuntime
}
