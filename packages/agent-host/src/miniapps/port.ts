import type { LinkedAppNoticeParams } from '@cc/protocol'
import type { wireReports } from './views/reports/wire-reports.js'
import type { LinkedMiniappCalls } from './linked/linked-miniapp-calls.js'
import type { MiniappAccess } from './reach/miniapp-access.js'
import type { RUN_STATUS_TOOL } from './reach/miniapp-call-bounds.js'
import type { FindMiniapp } from './reach/miniapp-lookup.js'
import type { MiniappSessions, MiniappSessionsHost, MiniappsMail } from './reach/miniapp-sessions.js'
import type { MiniappUpkeepFlow, MiniappUpkeepFlowHost, MiniappsProjects } from './reach/miniapp-upkeep-flow.js'
import type { proposedMcpServerNameError } from './rules/contract.js'
import type { miniappPlaces, Miniapps, insideProjectRefusal, offRefusal } from './runtime/runtime.js'
import type { miniappsNotAsked, LINKED_FRESH_MS, LinkedMiniapps } from './linked/linked-miniapps.js'
import type { OriginPorts } from './views/origin-ports.js'
import type { MINIAPP_NAMES_PREFIX, namedMiniapp } from './reach/miniapp-names.js'
import type { SessionMiniappsHub } from './reach/session-miniapps.js'
import type { UserMiniappAdoption } from './user-miniapp-adoption.js'
import type { ViewHost } from './views/view-host.js'
import type { miniappsRuntime } from './host-runtime.js'

export type { MiniappCallTexts } from './reach/miniapp-results.js'
export type { MiniappCheckTexts } from './reach/editable-miniapp.js'
export type { MiniappPlaces } from './found/discovery.js'
export type { MiniappRef } from './rules/ref.js'
export type { MiniappSessionKey } from './reach/session-key.js'
export type { LinkedApprove } from './reach/session-miniapps.js'
export type { MiniappUpkeepMethod, MiniappUpkeepTexts } from './reach/miniapp-upkeep-flow.js'
export type { AttachRefused, AttachTexts, NotAttachable } from './reach/miniapp-access.js'
export type { BrokerHost } from './broker/desk.js'
export type { MakeProject } from './runtime/miniapp-folders.js'
export type { InlineViews } from './views/inline-views.js'
export type { ReportFrame, Reports } from './views/reports/reports.js'
export type { ReportsWiring } from './views/reports/wire-reports.js'
export type { LinkedMiniappCalls } from './linked/linked-miniapp-calls.js'

export type MiniappsAcrossDoor = { calls: Pick<LinkedMiniappCalls, 'list' | 'call' | 'cancel'>; notice(hub: { id: string; name: string }, p: LinkedAppNoticeParams): Promise<void> }
export type { LookupTexts } from './reach/miniapp-lookup.js'
export type { PortBook } from './views/origin-ports.js'
export type { RuntimeTiming } from './runtime/runtime-types.js'
export type { MiniappAccess, MiniappSessions, MiniappSessionsHost, MiniappUpkeepFlow, MiniappUpkeepFlowHost, Miniapps, LinkedMiniapps, OriginPorts, SessionMiniappsHub, UserMiniappAdoption, ViewHost }

export type MiniappsModuleDeps = {
  readonly host: MiniappSessionsHost & MiniappUpkeepFlowHost
  readonly projects: MiniappsProjects
  readonly mail: () => MiniappsMail
}

export type HostMiniapps = {
  readonly sessions: MiniappSessions
  readonly upkeep: MiniappUpkeepFlow
  readonly miniappPlaces: typeof miniappPlaces
  readonly insideProjectRefusal: typeof insideProjectRefusal
  readonly offRefusal: typeof offRefusal
  readonly LINKED_FRESH_MS: typeof LINKED_FRESH_MS
  readonly miniappsNotAsked: typeof miniappsNotAsked
  readonly MiniappAccess: typeof MiniappAccess
  readonly SessionMiniappsHub: typeof SessionMiniappsHub
  readonly MINIAPP_NAMES_PREFIX: typeof MINIAPP_NAMES_PREFIX
  readonly namedMiniapp: typeof namedMiniapp
  readonly findApp: FindMiniapp
  readonly proposedMcpServerNameError: typeof proposedMcpServerNameError
  readonly RUN_STATUS_TOOL: typeof RUN_STATUS_TOOL
  readonly runtime: typeof miniappsRuntime
  readonly reports: typeof wireReports
}
