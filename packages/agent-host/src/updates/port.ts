import type { AgentVersionService } from './agent-versions.js'
import type { hostBuild, startActivityReport } from './keeper-link.js'
import type { UpdateApplyBroker } from './update-apply.js'
import type { restartEnded } from './update-ended.js'
import type { recordUpdateCut, recordUpdateEnded, UpdateResumeLists } from './update-resume.js'
import type { stoppedAtUpdate, updateNote } from './update-stopped.js'
import type { copyFollowsHost, installsByDefault, updateSwitches } from './update-switches.js'
import type { hostUpdateService, hubUpdatesMachines } from './updates.js'
import type { UpdatesAsked, UpdatesAskedHost } from './updates-asked.js'

export type { AgentVersionService } from './agent-versions.js'
export type { UpdateApplyBroker } from './update-apply.js'
export type { Ended, EndedRun, EndedTerminal } from './update-ended.js'
export type { UpdateResumeFolder, UpdateResumeLists } from './update-resume.js'
export type { Stopped } from './update-stopped.js'
export type { UpdateService } from './updates.js'
export type { UpdatesAsked, UpdatesAskedHost, UpdatesAskedTexts } from './updates-asked.js'

export type UpdatesDeps = { readonly host: UpdatesAskedHost }

/**
 * The updates, built once for the host: an agent's update_centralu (`asked`), and what main.ts and the sessions take of
 * updates: the update service, the apply broker and the agent versions main.ts makes, the switches, the keeper report, and
 * what an update's stop leaves for the next host
 */
export type HostUpdates = {
  readonly asked: UpdatesAsked
  readonly AgentVersionService: typeof AgentVersionService
  readonly UpdateApplyBroker: typeof UpdateApplyBroker
  readonly UpdateResumeLists: typeof UpdateResumeLists
  readonly hostUpdateService: typeof hostUpdateService
  readonly hubUpdatesMachines: typeof hubUpdatesMachines
  readonly updateSwitches: typeof updateSwitches
  readonly installsByDefault: typeof installsByDefault
  readonly copyFollowsHost: typeof copyFollowsHost
  readonly hostBuild: typeof hostBuild
  readonly startActivityReport: typeof startActivityReport
  readonly restartEnded: typeof restartEnded
  readonly recordUpdateEnded: typeof recordUpdateEnded
  readonly recordUpdateCut: typeof recordUpdateCut
  readonly stoppedAtUpdate: typeof stoppedAtUpdate
  readonly updateNote: typeof updateNote
}
