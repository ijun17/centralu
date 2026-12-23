import { miniappsNotAsked } from './linked/linked-miniapps.js'
import { miniappPlaces, insideProjectRefusal, offRefusal } from './runtime/runtime.js'
import { RUN_STATUS_TOOL } from './reach/miniapp-call-bounds.js'
import { namedMiniapp } from './reach/miniapp-names.js'
import type { HostMiniapps } from './port.js'

export { proposedMcpServerNameError } from './rules/contract.js'
export { MiniappAccess } from './reach/miniapp-access.js'
export { gitStatusForMiniapp } from './reach/miniapp-reader.js'
export { miniappsBackNotice, miniappsBackOn, miniappsPeers, miniappsReverse, hubMiniappCalls, linkedApprovals, linkedNotices, machineMiniappCalls } from './linked/miniapps-across.js'
export { CALLER_TOOLS } from './broker/broker.js'
export { HOST_CAPABILITIES } from './rules/capabilities.js'
export { miniappTemplateDir } from './found/discovery.js'
export { MANIFEST_FILE, MANIFEST_VERSION } from './rules/manifest.js'
export { Miniapps } from './runtime/runtime.js'
export { SECRETS_FILE } from './process/secrets.js'
export { onMiniappListChanged } from './rpc/miniapp-list-events.js'
export { storeRunLedger } from './miniapp-run-ledger.js'
export { runtimeViewSource } from './views/miniapp-view-source.js'
export { withDragRelay } from './views/drag-relay.js'
export { LinkedMiniapps } from './linked/linked-miniapps.js'
export { OriginPorts } from './views/origin-ports.js'
export { MINIAPP_NAMES_PREFIX, miniappNameOf } from './reach/miniapp-names.js'
export { SessionMiniappsHub } from './reach/session-miniapps.js'
export { ViewHost } from './views/view-host.js'
export { wire as wireResources } from './resources/index.js'
export { wire as wireUsedIn } from './used-in/index.js'

export const TOOL_MINIAPPS: Pick<HostMiniapps, 'namedMiniapp' | 'miniappsNotAsked' | 'offRefusal' | 'insideProjectRefusal' | 'miniappPlaces' | 'RUN_STATUS_TOOL'> = {
  namedMiniapp,
  miniappsNotAsked,
  offRefusal,
  insideProjectRefusal,
  miniappPlaces,
  RUN_STATUS_TOOL,
}
