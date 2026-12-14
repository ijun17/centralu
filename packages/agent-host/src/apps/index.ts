import { AppAccess, writeAppOff } from './app-access.js'
import { RUN_STATUS_TOOL } from './app-call-bounds.js'
import { appFinder, onMachine } from './app-lookup.js'
import { AppSessions } from './app-sessions.js'
import { AppUpkeepFlow } from './app-upkeep-flow.js'
import { proposedMcpServerNameError } from './contract.js'
import { appPlaces, insideProjectRefusal, offRefusal } from './external/runtime.js'
import { appsNotAsked, LINKED_FRESH_MS } from './linked-apps.js'
import { APP_NAMES_PREFIX, namedApp, SessionAppsHub } from './session-apps.js'
import { atAdoptedFolder } from './user-app-adoption.js'
import { appsRuntime } from './host-runtime.js'
import { wireReports } from './reports/wire-reports.js'
import type { AppsDeps, HostApps } from './port.js'

export type {
  AppAccess, AppCallTexts, AppCheckTexts, AppPlaces, AppRef, AppsDeps, AppSessionKey, AppSessions, AppSessionsHost, AppUpkeepFlow, AppUpkeepFlowHost, AppUpkeepMethod, AppUpkeepTexts, AttachRefused, AttachTexts, BrokerHost, ExternalApps, InlineViews, LinkedAppCalls, LinkedApprove, LinkedApps, LookupTexts, NotAttachable, OriginPorts, PortBook, ReportFrame, Reports, ReportsWiring, RuntimeTiming, HostApps, SessionAppsHub, UserAppAdoption, ViewHost,
} from './port.js'
export { DECLARATIONS } from './rpc.js'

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
    atAdoptedFolder,
    AppAccess,
    writeAppOff,
    SessionAppsHub,
    APP_NAMES_PREFIX,
    namedApp,
    findApp,
    onMachine,
    proposedMcpServerNameError,
    RUN_STATUS_TOOL,
    runtime: appsRuntime,
    reports: wireReports,
  }
}
