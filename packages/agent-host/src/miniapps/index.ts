import { AppAccess } from './reach/miniapp-access.js'
import { RUN_STATUS_TOOL } from './reach/miniapp-call-bounds.js'
import { appFinder } from './reach/miniapp-lookup.js'
import { AppSessions } from './reach/miniapp-sessions.js'
import { AppUpkeepFlow } from './reach/miniapp-upkeep-flow.js'
import { proposedMcpServerNameError } from './rules/contract.js'
import { appPlaces, insideProjectRefusal, offRefusal } from './runtime/runtime.js'
import { appsNotAsked, LINKED_FRESH_MS } from './linked/linked-miniapps.js'
import { APP_NAMES_PREFIX, namedApp, SessionAppsHub } from './reach/session-miniapps.js'
import { appsRuntime } from './host-runtime.js'
import { wireReports } from './views/reports/wire-reports.js'
import type { AppsDeps, HostApps } from './port.js'

export type {
  AppAccess, AppCallTexts, AppCheckTexts, AppPlaces, AppRef, AppsDeps, AppSessionKey, AppSessions, AppSessionsHost, AppUpkeepFlow, AppUpkeepFlowHost, AppUpkeepMethod, AppUpkeepTexts, AttachRefused, AttachTexts, BrokerHost, ExternalApps, InlineViews, LinkedAppCalls, LinkedApprove, LinkedApps, LookupTexts, NotAttachable, OriginPorts, PortBook, ReportFrame, Reports, ReportsWiring, RuntimeTiming, HostApps, SessionAppsHub, UserAppAdoption, ViewHost,
} from './port.js'
export { DECLARATIONS } from './rpc/rpc.js'

export function wire(deps: AppsDeps): HostApps {
  const findApp = appFinder(deps.projects.findProject)
  return {
    sessions: new AppSessions(deps.host, deps.mail, (...a) => deps.projects.files.workspace(...a)),
    upkeep: new AppUpkeepFlow(deps.host, deps.projects, findApp),
    appPlaces,
    insideProjectRefusal,
    offRefusal,
    LINKED_FRESH_MS,
    appsNotAsked,
    AppAccess,
    SessionAppsHub,
    APP_NAMES_PREFIX,
    namedApp,
    findApp,
    proposedMcpServerNameError,
    RUN_STATUS_TOOL,
    runtime: appsRuntime,
    reports: wireReports,
  }
}
