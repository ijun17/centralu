import type { LinkedAppNoticeParams } from '@cc/protocol'
import type { wireReports } from './views/reports/wire-reports.js'
import type { LinkedAppCalls } from './linked/linked-miniapp-calls.js'
import type { AppAccess } from './reach/miniapp-access.js'
import type { RUN_STATUS_TOOL } from './reach/miniapp-call-bounds.js'
import type { FindApp } from './reach/miniapp-lookup.js'
import type { AppSessions, AppSessionsHost, AppsMail } from './reach/miniapp-sessions.js'
import type { AppUpkeepFlow, AppUpkeepFlowHost, AppsProjects } from './reach/miniapp-upkeep-flow.js'
import type { proposedMcpServerNameError } from './rules/contract.js'
import type { appPlaces, ExternalApps, insideProjectRefusal, offRefusal } from './runtime/runtime.js'
import type { appsNotAsked, LINKED_FRESH_MS, LinkedApps } from './linked/linked-miniapps.js'
import type { OriginPorts } from './views/origin-ports.js'
import type { APP_NAMES_PREFIX, namedApp, SessionAppsHub } from './reach/session-miniapps.js'
import type { UserAppAdoption } from './user-miniapp-adoption.js'
import type { ViewHost } from './views/view-host.js'
import type { appsRuntime } from './host-runtime.js'

export type { AppCallTexts } from './reach/miniapp-results.js'
export type { AppCheckTexts } from './reach/miniapp-sessions.js'
export type { AppPlaces } from './found/discovery.js'
export type { AppRef } from './views/view-host.js'
export type { AppSessionKey, LinkedApprove } from './reach/session-miniapps.js'
export type { AppUpkeepMethod, AppUpkeepTexts } from './reach/miniapp-upkeep-flow.js'
export type { AttachRefused, AttachTexts, NotAttachable } from './reach/miniapp-access.js'
export type { BrokerHost } from './broker/desk.js'
export type { MakeProject } from './runtime/miniapp-folders.js'
export type { InlineViews } from './views/inline-views.js'
export type { ReportFrame, Reports } from './views/reports/reports.js'
export type { ReportsWiring } from './views/reports/wire-reports.js'
export type { LinkedAppCalls } from './linked/linked-miniapp-calls.js'

export type AppsAcrossDoor = { calls: Pick<LinkedAppCalls, 'list' | 'call' | 'cancel'>; notice(hub: { id: string; name: string }, p: LinkedAppNoticeParams): Promise<void> }
export type { LookupTexts } from './reach/miniapp-lookup.js'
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
