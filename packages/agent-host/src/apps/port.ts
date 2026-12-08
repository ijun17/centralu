import type { AppAccess, readAppOff, writeAppOff } from './app-access.js'
import type { RUN_STATUS_TOOL } from './app-call-bounds.js'
import type { broadcastAppChanges, broadcastAppRuns } from './app-change-events.js'
import type { onExternalAppListChanged } from './app-list-events.js'
import type { findApp, onMachine } from './app-lookup.js'
import type { storePermissionBook } from './app-permission-book.js'
import type { storeRunLedger } from './app-run-ledger.js'
import type { AppSessions, AppSessionsHost } from './app-sessions.js'
import type { AppUpkeepFlow, AppUpkeepFlowHost } from './app-upkeep-flow.js'
import type { runtimeViewSource } from './app-view-source.js'
import type { appsBackNotice, appsBackOn, appsPeers, appsReverse, hubAppCalls, linkedApprovals, linkedNotices, machineAppCalls } from './apps-across.js'
import type { proposedMcpServerNameError } from './contract.js'
import type { appPlaces, ExternalApps, insideProjectRefusal, offRefusal } from './external/runtime.js'
import type { attachInlineViews } from './inline-views.js'
import type { appsNotAsked, LINKED_FRESH_MS, LinkedApps } from './linked-apps.js'
import type { linkedViews } from './linked-views.js'
import type { OriginPorts, parsePortBook } from './origin-ports.js'
import type { APP_NAMES_PREFIX, namedApp, SessionAppsHub } from './session-apps.js'
import type { adoptedProjectOf, adoptedUserApp, atAdoptedFolder, UserAppAdoption } from './user-app-adoption.js'
import type { recordViewHandover, restoreViewHandover } from './view-handover.js'
import type { ViewHost } from './view-host.js'

export type { AppCallTexts } from './app-results.js'
export type { AppCheckTexts } from './app-sessions.js'
export type { AppPlaces } from './external/discovery.js'
export type { AppRef } from './view-host.js'
export type { AppSessionKey, LinkedApprove } from './session-apps.js'
export type { AppUpkeepAnswer, AppUpkeepTexts } from './app-upkeep-flow.js'
export type { AttachRefused, AttachTexts, NotAttachable } from './app-access.js'
export type { BrokerHost } from './external/desk.js'
export type { InlineViews } from './inline-views.js'
export type { LinkedAppCalls } from './linked-app-calls.js'
export type { LookupTexts } from './app-lookup.js'
export type { PortBook } from './origin-ports.js'
export type { RuntimeTiming } from './external/runtime-types.js'
export type { AppUpkeepRequest } from '../adapters/contract/centralu-tools.js'
export type { AppAccess, AppSessions, AppSessionsHost, AppUpkeepFlow, AppUpkeepFlowHost, ExternalApps, LinkedApps, OriginPorts, SessionAppsHub, UserAppAdoption, ViewHost }

/** What `wire()` is handed: the manager, as the app sessions and the app upkeep commands reach it */
export type AppsDeps = { readonly host: AppSessionsHost & AppUpkeepFlowHost }

/**
 * The apps as the host takes them (docs/architecture.md §2), built once by `wire()`: the sessions an app owns and the Assistant's
 * app upkeep commands, what the assembly builds the external app runtime, the view host and the links' app parts with, and the
 * rules and lookups of apps the other modules apply
 */
export type HostApps = {
  readonly sessions: AppSessions
  readonly upkeep: AppUpkeepFlow
  readonly ExternalApps: typeof ExternalApps
  readonly appPlaces: typeof appPlaces
  readonly insideProjectRefusal: typeof insideProjectRefusal
  readonly offRefusal: typeof offRefusal
  readonly ViewHost: typeof ViewHost
  readonly LinkedApps: typeof LinkedApps
  readonly LINKED_FRESH_MS: typeof LINKED_FRESH_MS
  readonly appsNotAsked: typeof appsNotAsked
  readonly OriginPorts: typeof OriginPorts
  readonly parsePortBook: typeof parsePortBook
  readonly UserAppAdoption: typeof UserAppAdoption
  readonly adoptedProjectOf: typeof adoptedProjectOf
  readonly adoptedUserApp: typeof adoptedUserApp
  readonly atAdoptedFolder: typeof atAdoptedFolder
  readonly AppAccess: typeof AppAccess
  readonly readAppOff: typeof readAppOff
  readonly writeAppOff: typeof writeAppOff
  readonly SessionAppsHub: typeof SessionAppsHub
  readonly APP_NAMES_PREFIX: typeof APP_NAMES_PREFIX
  readonly namedApp: typeof namedApp
  readonly storeRunLedger: typeof storeRunLedger
  readonly storePermissionBook: typeof storePermissionBook
  readonly runtimeViewSource: typeof runtimeViewSource
  readonly attachInlineViews: typeof attachInlineViews
  readonly linkedViews: typeof linkedViews
  readonly appsBackNotice: typeof appsBackNotice
  readonly appsBackOn: typeof appsBackOn
  readonly appsPeers: typeof appsPeers
  readonly appsReverse: typeof appsReverse
  readonly hubAppCalls: typeof hubAppCalls
  readonly linkedApprovals: typeof linkedApprovals
  readonly linkedNotices: typeof linkedNotices
  readonly machineAppCalls: typeof machineAppCalls
  readonly broadcastAppChanges: typeof broadcastAppChanges
  readonly broadcastAppRuns: typeof broadcastAppRuns
  readonly onExternalAppListChanged: typeof onExternalAppListChanged
  readonly recordViewHandover: typeof recordViewHandover
  readonly restoreViewHandover: typeof restoreViewHandover
  readonly findApp: typeof findApp
  readonly onMachine: typeof onMachine
  readonly proposedMcpServerNameError: typeof proposedMcpServerNameError
  readonly RUN_STATUS_TOOL: typeof RUN_STATUS_TOOL
}
