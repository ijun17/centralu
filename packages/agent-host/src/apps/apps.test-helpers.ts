import { appsNotAsked } from './linked-apps.js'
import { appPlaces, insideProjectRefusal, offRefusal } from './external/runtime.js'
import { RUN_STATUS_TOOL } from './app-call-bounds.js'
import { namedApp } from './session-apps.js'
import type { HostApps } from './port.js'

/* What a test outside apps builds or reads of it without a whole host: the values its front door gives the host through `wire()` only */

export { proposedMcpServerNameError } from './contract.js'
export { AppAccess, readAppOff } from './app-access.js'
export { gitStatusForApp } from './app-sessions.js'
export { appsBackNotice, appsBackOn, appsPeers, appsReverse, hubAppCalls, linkedApprovals, linkedNotices, machineAppCalls } from './apps-across.js'
export { BROKER_TOOLS } from './external/broker.js'
export { HOST_CAPABILITIES } from './external/capabilities.js'
export { appTemplateDir } from './external/discovery.js'
export { MANIFEST_FILE, MANIFEST_VERSION } from './external/manifest.js'
export { canonicalJson } from './external/runs.js'
export { ExternalApps } from './external/runtime.js'
export { SECRETS_FILE } from './external/secrets.js'
export { onExternalAppListChanged } from './app-list-events.js'
export { storePermissionBook } from './app-permission-book.js'
export { storeRunLedger } from './app-run-ledger.js'
export { runtimeViewSource } from './app-view-source.js'
export { withDragRelay } from './drag-relay.js'
export { LinkedApps } from './linked-apps.js'
export { OriginPorts } from './origin-ports.js'
export { APP_NAMES_PREFIX, appNameOf, SessionAppsHub } from './session-apps.js'
export { ViewHost } from './view-host.js'

/** What the app tool reads of apps (`ToolContext.appsModule`) */
export const TOOL_APPS: Pick<HostApps, 'namedApp' | 'appsNotAsked' | 'offRefusal' | 'insideProjectRefusal' | 'appPlaces' | 'RUN_STATUS_TOOL'> = {
  namedApp,
  appsNotAsked,
  offRefusal,
  insideProjectRefusal,
  appPlaces,
  RUN_STATUS_TOOL,
}
