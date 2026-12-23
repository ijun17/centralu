import type { LinkedAppNoticeParams } from '@cc/protocol'
import type { wireReports } from './views/reports/wire-reports.js'
import type { LinkedAppCalls } from './linked/linked-addon-calls.js'
import type { AppAccess } from './reach/addon-access.js'
import type { RUN_STATUS_TOOL } from './reach/addon-call-bounds.js'
import type { FindApp } from './reach/addon-lookup.js'
import type { AppSessions, AppSessionsHost, AppsMail } from './reach/addon-sessions.js'
import type { AppUpkeepFlow, AppUpkeepFlowHost, AppsProjects } from './reach/addon-upkeep-flow.js'
import type { proposedMcpServerNameError } from './rules/contract.js'
import type { appPlaces, ExternalApps, insideProjectRefusal, offRefusal } from './runtime/runtime.js'
import type { appsNotAsked, LINKED_FRESH_MS, LinkedApps } from './linked/linked-addons.js'
import type { OriginPorts } from './views/origin-ports.js'
import type { APP_NAMES_PREFIX, namedApp, SessionAppsHub } from './reach/session-addons.js'
import type { UserAppAdoption } from './user-addon-adoption.js'
import type { ViewHost } from './views/view-host.js'
import type { appsRuntime } from './host-runtime.js'

export type { AppCallTexts } from './reach/addon-results.js'
export type { AppCheckTexts } from './reach/addon-sessions.js'
export type { AppPlaces } from './found/discovery.js'
export type { AppRef } from './views/view-host.js'
export type { AppSessionKey, LinkedApprove } from './reach/session-addons.js'
export type { AppUpkeepMethod, AppUpkeepTexts } from './reach/addon-upkeep-flow.js'
export type { AttachRefused, AttachTexts, NotAttachable } from './reach/addon-access.js'
export type { BrokerHost } from './broker/desk.js'
export type { MakeProject } from './runtime/addon-folders.js'
export type { InlineViews } from './views/inline-views.js'
export type { ReportFrame, Reports } from './views/reports/reports.js'
export type { ReportsWiring } from './views/reports/wire-reports.js'
export type { LinkedAppCalls } from './linked/linked-addon-calls.js'

export type AppsAcrossDoor = { calls: Pick<LinkedAppCalls, 'list' | 'call' | 'cancel'>; notice(hub: { id: string; name: string }, p: LinkedAppNoticeParams): Promise<void> }
export type { LookupTexts } from './reach/addon-lookup.js'
export type { PortBook } from './views/origin-ports.js'
export type { RuntimeTiming } from './runtime/runtime-types.js'
export type { AppAccess, AppSessions, AppSessionsHost, AppUpkeepFlow, AppUpkeepFlowHost, ExternalApps, LinkedApps, OriginPorts, SessionAppsHub, UserAppAdoption, ViewHost }

export type AppsDeps = {
  readonly host: AppSessionsHost & AppUpkeepFlowHost
  readonly projects: AppsProjects
  readonly mail: () => AppsMail
}

export type HostApps = {
  readonly sessions: AppSessions
  readonly upkeep: AppUpkeepFlow
  readonly appPlaces: typeof appPlaces
  readonly insideProjectRefusal: typeof insideProjectRefusal
  readonly offRefusal: typeof offRefusal
  readonly LINKED_FRESH_MS: typeof LINKED_FRESH_MS
  readonly appsNotAsked: typeof appsNotAsked
  readonly AppAccess: typeof AppAccess
  readonly SessionAppsHub: typeof SessionAppsHub
  readonly APP_NAMES_PREFIX: typeof APP_NAMES_PREFIX
  readonly namedApp: typeof namedApp
  readonly findApp: FindApp
  readonly proposedMcpServerNameError: typeof proposedMcpServerNameError
  readonly RUN_STATUS_TOOL: typeof RUN_STATUS_TOOL
  readonly runtime: typeof appsRuntime
  readonly reports: typeof wireReports
}
