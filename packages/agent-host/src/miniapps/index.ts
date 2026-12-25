import { MiniappAccess } from './reach/miniapp-access.js'
import { RUN_STATUS_TOOL } from './reach/miniapp-call-bounds.js'
import { miniappFinder } from './reach/miniapp-lookup.js'
import { MiniappSessions } from './reach/miniapp-sessions.js'
import { MiniappUpkeepFlow } from './reach/miniapp-upkeep-flow.js'
import { proposedMcpServerNameError } from './rules/contract.js'
import { miniappPlaces, insideProjectRefusal, offRefusal } from './runtime/runtime.js'
import { miniappsNotAsked, LINKED_FRESH_MS } from './linked/linked-miniapps.js'
import { MINIAPP_NAMES_PREFIX, namedMiniapp } from './reach/miniapp-names.js'
import { SessionMiniappsHub } from './reach/session-miniapps.js'
import { miniappsRuntime } from './host-runtime.js'
import { opaquePage } from './views/opaque-page.js'
import { printPage } from './views/print-page.js'
import type { MiniappsModuleDeps, HostMiniapps } from './port.js'

export type {
  MiniappAccess, MiniappCallTexts, MiniappCheckTexts, MiniappPlaces, MiniappRef, MiniappsModuleDeps, MiniappSessionKey, MiniappSessions, MiniappSessionsHost, MiniappUpkeepFlow, MiniappUpkeepFlowHost, MiniappUpkeepMethod, MiniappUpkeepTexts, AttachRefused, AttachTexts, BrokerHost, Miniapps, InlineViews, LinkedMiniappCalls, LinkedApprove, LinkedMiniapps, LookupTexts, NotAttachable, OriginPorts, PortBook, RuntimeTiming, HostMiniapps, SessionMiniappsHub, UserMiniappAdoption, ViewHost,
} from './port.js'
export { DECLARATIONS } from './rpc/rpc.js'

export function wire(deps: MiniappsModuleDeps): HostMiniapps {
  const findApp = miniappFinder(deps.projects.findProject)
  return {
    sessions: new MiniappSessions(deps.host, deps.mail, (...a) => deps.projects.files.workspace(...a)),
    upkeep: new MiniappUpkeepFlow(deps.host, deps.projects, findApp),
    miniappPlaces,
    insideProjectRefusal,
    offRefusal,
    LINKED_FRESH_MS,
    miniappsNotAsked,
    MiniappAccess,
    SessionMiniappsHub,
    MINIAPP_NAMES_PREFIX,
    namedMiniapp,
    findApp,
    proposedMcpServerNameError,
    RUN_STATUS_TOOL,
    runtime: miniappsRuntime,
    opaquePage,
    printPage,
  }
}
