import type { HostApps } from '../apps/port.js'
import type { SessionMail } from '../mail/port.js'
import type { HostPreferences } from '../preferences/port.js'
import type { SessionProjects } from '../projects/port.js'
import type { HostUpdates } from '../updates/port.js'
import type { HostUsage } from '../usage/port.js'

/**
 * The modules the assembly builds over the sessions, which the sessions reach in turn (`SessionsDeps.modules`): a file inside
 * sessions/ that needs another module takes this from the wire, never a name on the sessions' parts
 */
export type SessionsModules = {
  readonly projects: Pick<SessionProjects, 'registry' | 'branchPr' | 'creation' | 'deletion' | 'files' | 'trust' | 'readProjects' | 'findProject' | 'listedProject' | 'matchProjects' | 'projectNamed'>
  readonly usage: Pick<HostUsage, 'ledger' | 'recorder' | 'startHistory' | 'historyFor' | 'addRow' | 'tokensOf'>
  readonly preferences: Pick<HostPreferences, 'store' | 'adoptOpenedSettings' | 'flow'>
  readonly updates: Pick<HostUpdates, 'asked' | 'recordUpdateCut' | 'stoppedAtUpdate' | 'UpdateResumeLists' | 'updateNote'>
  readonly apps: Pick<HostApps, 'sessions' | 'APP_NAMES_PREFIX' | 'AppAccess' | 'LINKED_FRESH_MS' | 'SessionAppsHub' | 'proposedMcpServerNameError' | 'writeAppOff'>
  readonly mail: Pick<SessionMail, 'view' | 'MailNotAtRest' | 'bodyRefusal' | 'isHubSender' | 'takeInput' | 'mailLine'>
}
