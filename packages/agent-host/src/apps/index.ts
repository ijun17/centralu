import { AppAccess, readAppOff, writeAppOff } from './app-access.js'
import { RUN_STATUS_TOOL } from './app-call-bounds.js'
import { broadcastAppChanges, broadcastAppRuns } from './app-change-events.js'
import { onExternalAppListChanged } from './app-list-events.js'
import { findApp, onMachine } from './app-lookup.js'
import { storePermissionBook } from './app-permission-book.js'
import { storeRunLedger } from './app-run-ledger.js'
import { AppSessions } from './app-sessions.js'
import { AppUpkeepFlow } from './app-upkeep-flow.js'
import { runtimeViewSource } from './app-view-source.js'
import { appsBackNotice, appsBackOn, appsPeers, appsReverse, hubAppCalls, linkedApprovals, linkedNotices, machineAppCalls } from './apps-across.js'
import { proposedMcpServerNameError } from './contract.js'
import { appPlaces, ExternalApps, insideProjectRefusal, offRefusal } from './external/runtime.js'
import { attachInlineViews } from './inline-views.js'
import { appsNotAsked, LINKED_FRESH_MS, LinkedApps } from './linked-apps.js'
import { linkedViews } from './linked-views.js'
import { OriginPorts, parsePortBook } from './origin-ports.js'
import { APP_NAMES_PREFIX, namedApp, SessionAppsHub } from './session-apps.js'
import { adoptedProjectOf, adoptedUserApp, atAdoptedFolder, UserAppAdoption } from './user-app-adoption.js'
import { recordViewHandover, restoreViewHandover } from './view-handover.js'
import { ViewHost } from './view-host.js'
import type { AppsDeps, HostApps } from './port.js'

export type {
  AppAccess, AppCallTexts, AppCheckTexts, AppPlaces, AppRef, AppsDeps, AppSessionKey, AppSessions, AppSessionsHost, AppUpkeepAnswer, AppUpkeepFlow, AppUpkeepFlowHost, AppUpkeepRequest, AppUpkeepTexts, AttachRefused, AttachTexts, BrokerHost, ExternalApps, InlineViews, LinkedAppCalls, LinkedApprove, LinkedApps, LookupTexts, NotAttachable, OriginPorts, PortBook, RuntimeTiming, HostApps, SessionAppsHub, UserAppAdoption, ViewHost,
} from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The apps, built once for the host (docs/architecture.md §2) */
export function wire(deps: AppsDeps): HostApps {
  return {
    sessions: new AppSessions(deps.host),
    upkeep: new AppUpkeepFlow(deps.host),
    ExternalApps,
    appPlaces,
    insideProjectRefusal,
    offRefusal,
    ViewHost,
    LinkedApps,
    LINKED_FRESH_MS,
    appsNotAsked,
    OriginPorts,
    parsePortBook,
    UserAppAdoption,
    adoptedProjectOf,
    adoptedUserApp,
    atAdoptedFolder,
    AppAccess,
    readAppOff,
    writeAppOff,
    SessionAppsHub,
    APP_NAMES_PREFIX,
    namedApp,
    storeRunLedger,
    storePermissionBook,
    runtimeViewSource,
    attachInlineViews,
    linkedViews,
    appsBackNotice,
    appsBackOn,
    appsPeers,
    appsReverse,
    hubAppCalls,
    linkedApprovals,
    linkedNotices,
    machineAppCalls,
    broadcastAppChanges,
    broadcastAppRuns,
    onExternalAppListChanged,
    recordViewHandover,
    restoreViewHandover,
    findApp,
    onMachine,
    proposedMcpServerNameError,
    RUN_STATUS_TOOL,
  }
}
