import type { recordUpdateCut, UpdateResumeLists } from './update-resume.js'
import type { stoppedAtUpdate, updateNote } from './update-stopped.js'
import type { UpdatesAsked, UpdatesAskedHost } from './updates-asked.js'
import type { updatesHost } from './host-runtime.js'

export type { AgentVersionService } from './agent-versions.js'
export type { UpdateApplyBroker } from './update-apply.js'
export type { Ended, EndedRun, EndedTerminal } from './update-ended.js'
export type { UpdateResumeFolder, UpdateResumeLists } from './update-resume.js'
export type { Stopped } from './update-stopped.js'
export type { UpdateService } from './updates.js'
export type { UpdatesAsked, UpdatesAskedHost, UpdatesAskedTexts } from './updates-asked.js'

export type UpdatesDeps = { readonly host: UpdatesAskedHost }

/**
 * The updates, built once for the host: an agent's update_centralu (`asked`), what an update's stop leaves for the next host as
 * the sessions read it, and the host's updates the assembly makes (`host`)
 */
export type HostUpdates = {
  readonly asked: UpdatesAsked
  readonly UpdateResumeLists: typeof UpdateResumeLists
  readonly recordUpdateCut: typeof recordUpdateCut
  readonly stoppedAtUpdate: typeof stoppedAtUpdate
  readonly updateNote: typeof updateNote
  /** The host's updates, made once by the assembly: its own, the agent CLIs', an agent's "Apply now" */
  /** The host's updates, made over this module's `asked` */
  host(deps: Omit<Parameters<typeof updatesHost>[0], 'asked'>): ReturnType<typeof updatesHost>
}
