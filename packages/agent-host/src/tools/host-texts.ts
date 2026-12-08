import { APP_CALL_TEXTS, APP_CHECK_TEXTS, ATTACH_TEXTS, RUN_STATUS_SPEC } from './app-call-texts.js'
import { ARCHIVE_TEXTS } from './centralu/archive.js'
import { MACHINE_TEXTS } from './centralu/machines.js'
import { APP_UPKEEP_ALL_TEXTS, HOUSEKEEPING_TEXTS, PREFERENCES_ALL_TEXTS, TRUST_TEXTS } from './centralu/texts.js'
import { COMPACT_TEXTS } from './compact-texts.js'
import { PROJECT_CREATION_TEXTS, PROJECT_LOOKUP_TEXTS, REGISTRY_TEXTS } from './project-texts.js'
import { REMOTE_START_TEXTS } from './remote-texts.js'
import { LOCAL_PORTS_TEXTS, MAIL_SESSION_TEXTS, UPDATES_ASKED_TEXTS } from './seat-texts.js'
import { SESSION_TEXTS } from './session-texts.js'
import { START_TEXTS } from './start-texts.js'

/** The MCP module's words for each module below it (design §10: the lower modules get their texts from the host's wiring) */
export const HOST_TEXTS = {
  parts: {
    startTexts: START_TEXTS,
    remoteTexts: REMOTE_START_TEXTS,
    sessionTexts: SESSION_TEXTS,
    projectLookupTexts: PROJECT_LOOKUP_TEXTS,
    localPortsTexts: LOCAL_PORTS_TEXTS,
    appCallTexts: APP_CALL_TEXTS,
    attachTexts: ATTACH_TEXTS,
    runStatusSpec: RUN_STATUS_SPEC,
    archiveTexts: ARCHIVE_TEXTS,
  },
  modules: {
    archiveTexts: ARCHIVE_TEXTS,
    creationTexts: PROJECT_CREATION_TEXTS,
    registryTexts: REGISTRY_TEXTS,
    updatesTexts: UPDATES_ASKED_TEXTS,
    mailSessionTexts: MAIL_SESSION_TEXTS,
    appCheckTexts: APP_CHECK_TEXTS,
    trustTexts: TRUST_TEXTS,
    appUpkeepTexts: APP_UPKEEP_ALL_TEXTS,
    preferencesTexts: PREFERENCES_ALL_TEXTS,
    machineTexts: MACHINE_TEXTS,
  },
  housekeeping: HOUSEKEEPING_TEXTS,
  compact: COMPACT_TEXTS,
}
