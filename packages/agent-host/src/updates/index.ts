import { recordUpdateCut, UpdateResumeLists } from './update-resume.js'
import { stoppedAtUpdate, updateNote } from './update-stopped.js'
import { UpdatesAsked } from './updates-asked.js'
import { updatesHost } from './host-runtime.js'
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
    UpdateResumeLists,
    recordUpdateCut,
    stoppedAtUpdate,
    updateNote,
    host: updatesHost,
  }
}
