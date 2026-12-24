import type { HostMiniapps } from '../miniapps/port.js'
import type { SessionMail } from '../mail/port.js'
import type { HostPreferences } from '../preferences/port.js'
import type { SessionProjects } from '../projects/port.js'
import type { HostUpdates } from '../updates/port.js'
import type { HostUsage } from '../usage/port.js'

export type SessionsModules = {
  readonly projects: Pick<SessionProjects, 'registry' | 'branchPr' | 'creation' | 'deletion' | 'files' | 'trust' | 'readProjects' | 'findProject' | 'listedProject' | 'matchProjects' | 'projectNamed'>
  readonly usage: Pick<HostUsage, 'ledger' | 'recorder' | 'startHistory' | 'historyFor' | 'addRow' | 'tokensOf'>
  readonly preferences: Pick<HostPreferences, 'store' | 'adoptOpenedSettings' | 'flow'>
  readonly updates: Pick<HostUpdates, 'asked' | 'recordUpdateCut' | 'stoppedAtUpdate' | 'UpdateResumeLists' | 'updateNote'>
  readonly apps: Pick<HostMiniapps, 'sessions' | 'MINIAPP_NAMES_PREFIX' | 'MiniappAccess' | 'LINKED_FRESH_MS' | 'SessionMiniappsHub' | 'proposedMcpServerNameError'>
  readonly mail: Pick<SessionMail, 'view' | 'MailNotAtRest' | 'bodyRefusal' | 'isHubSender' | 'takeInput' | 'mailLine'>
}
