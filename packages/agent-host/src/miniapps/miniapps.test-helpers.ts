import { appsNotAsked } from './linked/linked-miniapps.js'
import { appPlaces, insideProjectRefusal, offRefusal } from './runtime/runtime.js'
import { RUN_STATUS_TOOL } from './reach/miniapp-call-bounds.js'
import { namedApp } from './reach/session-miniapps.js'
import type { HostApps } from './port.js'

export { proposedMcpServerNameError } from './rules/contract.js'
export { AppAccess } from './reach/miniapp-access.js'
export { gitStatusForApp } from './reach/miniapp-sessions.js'
export { appsBackNotice, appsBackOn, appsPeers, appsReverse, hubAppCalls, linkedApprovals, linkedNotices, machineAppCalls } from './linked/miniapps-across.js'
export { CALLER_TOOLS } from './broker/broker.js'
export { HOST_CAPABILITIES } from './rules/capabilities.js'
export { appTemplateDir } from './found/discovery.js'
export { MANIFEST_FILE, MANIFEST_VERSION } from './rules/manifest.js'
export { ExternalApps } from './runtime/runtime.js'
export { SECRETS_FILE } from './process/secrets.js'
export { onExternalAppListChanged } from './rpc/miniapp-list-events.js'
export { storeRunLedger } from './miniapp-run-ledger.js'
export { runtimeViewSource } from './views/miniapp-view-source.js'
export { withDragRelay } from './views/drag-relay.js'
export { LinkedApps } from './linked/linked-miniapps.js'
export { OriginPorts } from './views/origin-ports.js'
export { APP_NAMES_PREFIX, appNameOf, SessionAppsHub } from './reach/session-miniapps.js'
export { ViewHost } from './views/view-host.js'
export { wire as wireResources } from './resources/index.js'
export { wire as wireUsedIn } from './used-in/index.js'

export const TOOL_APPS: Pick<HostApps, 'namedApp' | 'appsNotAsked' | 'offRefusal' | 'insideProjectRefusal' | 'appPlaces' | 'RUN_STATUS_TOOL'> = {
  namedApp,
  appsNotAsked,
  offRefusal,
  insideProjectRefusal,
  appPlaces,
  RUN_STATUS_TOOL,
}
