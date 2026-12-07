import { SessionManager, type ManagerWiring } from './sessions/manager.js'
import { TrashFlow } from './sessions/archive/trash-flow.js'
import type { HostCards } from './sessions/host-cards.js'
import { SessionTools } from './tools/session-tools.js'
import { START_TEXTS } from './tools/start-texts.js'
import { REMOTE_START_TEXTS } from './tools/remote-texts.js'
import { ARCHIVE_TEXTS } from './tools/centralu/archive.js'
import { MACHINE_TEXTS } from './tools/centralu/machines.js'
import { APP_UPKEEP_ALL_TEXTS, HOUSEKEEPING_TEXTS, PREFERENCES_ALL_TEXTS, TRUST_TEXTS } from './tools/centralu/texts.js'
import { COMPACT_TEXTS } from './tools/compact-texts.js'
import { SESSION_TEXTS } from './tools/session-texts.js'
import { PROJECT_CREATION_TEXTS, PROJECT_LOOKUP_TEXTS, REGISTRY_TEXTS } from './tools/project-texts.js'
import { APP_CALL_TEXTS, APP_CHECK_TEXTS, ATTACH_TEXTS, RUN_STATUS_SPEC } from './tools/app-call-texts.js'
import { LOCAL_PORTS_TEXTS, MAIL_SESSION_TEXTS, SEAT_TEXTS, UPDATES_ASKED_TEXTS } from './tools/seat-texts.js'

/** The MCP module plugged into the sessions module (design §10): its words for each module, and its tools over the ports */
const AGENT_WIRING: ManagerWiring = {
  texts: {
    parts: {
      startTexts: START_TEXTS,
      remoteTexts: REMOTE_START_TEXTS,
      sessionTexts: SESSION_TEXTS,
      projectLookupTexts: PROJECT_LOOKUP_TEXTS,
      creationTexts: PROJECT_CREATION_TEXTS,
      registryTexts: REGISTRY_TEXTS,
      updatesTexts: UPDATES_ASKED_TEXTS,
      mailSessionTexts: MAIL_SESSION_TEXTS,
      localPortsTexts: LOCAL_PORTS_TEXTS,
      appCallTexts: APP_CALL_TEXTS,
      attachTexts: ATTACH_TEXTS,
      appCheckTexts: APP_CHECK_TEXTS,
      runStatusSpec: RUN_STATUS_SPEC,
      archiveTexts: ARCHIVE_TEXTS,
      trustTexts: TRUST_TEXTS,
      appUpkeepTexts: APP_UPKEEP_ALL_TEXTS,
      preferencesTexts: PREFERENCES_ALL_TEXTS,
      machineTexts: MACHINE_TEXTS,
    },
    seat: SEAT_TEXTS,
    housekeeping: HOUSEKEEPING_TEXTS,
    compact: COMPACT_TEXTS,
  },
  tools: (parts, ports) => new SessionTools(parts, ports),
}

/**
 * The session archive's commands with their answers worded, asking through `askHost`: a host request's card (host-requests.ts) for
 * the window's own purge commands, which name no calling session, so the card is always raised
 */
export function trashFlowAsking(askHost: HostCards['askHost']): TrashFlow {
  return new TrashFlow({ archiveTexts: ARCHIVE_TEXTS, meta: new Map(), hostCards: { askHost } })
}

/** The manager's arguments but the wiring */
type HostManagerArgs = ConstructorParameters<typeof SessionManager> extends [ManagerWiring, ...infer Rest] ? Rest : never

/** The session manager as the host runs it: with the MCP module plugged in (the host and every test that runs a real manager) */
export class HostSessionManager extends SessionManager {
  declare readonly tools: SessionTools

  constructor(...args: HostManagerArgs) {
    super(AGENT_WIRING, ...args)
  }
}
