import { AgentVersionService } from './agent-versions.js'
import { hostBuild, startActivityReport } from './keeper-link.js'
import { UpdateApplyBroker } from './update-apply.js'
import { restartEnded } from './update-ended.js'
import { recordUpdateCut, recordUpdateEnded, UpdateResumeLists } from './update-resume.js'
import { stoppedAtUpdate, updateNote } from './update-stopped.js'
import { copyFollowsHost, installsByDefault, updateSwitches } from './update-switches.js'
import { hostUpdateService, hubUpdatesMachines } from './updates.js'
import { UpdatesAsked } from './updates-asked.js'
import type { HostUpdates, UpdatesDeps } from './port.js'

export type {
  AgentVersionService, Ended, EndedRun, EndedTerminal, HostUpdates, Stopped, UpdateApplyBroker, UpdateResumeFolder, UpdateService, UpdatesAsked, UpdatesAskedHost,
  UpdatesAskedTexts, UpdatesDeps,
} from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The updates, built once for the host (docs/architecture.md §2) */
export function wire(deps: UpdatesDeps): HostUpdates {
  return {
    asked: new UpdatesAsked(deps.host),
    AgentVersionService,
    UpdateApplyBroker,
    UpdateResumeLists,
    hostUpdateService,
    hubUpdatesMachines,
    updateSwitches,
    installsByDefault,
    copyFollowsHost,
    hostBuild,
    startActivityReport,
    restartEnded,
    recordUpdateEnded,
    recordUpdateCut,
    stoppedAtUpdate,
    updateNote,
  }
}
