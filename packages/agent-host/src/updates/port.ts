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

export type HostUpdates = {
  readonly asked: UpdatesAsked
  readonly UpdateResumeLists: typeof UpdateResumeLists
  readonly recordUpdateCut: typeof recordUpdateCut
  readonly stoppedAtUpdate: typeof stoppedAtUpdate
  readonly updateNote: typeof updateNote
  host(deps: Omit<Parameters<typeof updatesHost>[0], 'asked' | 'texts'>): ReturnType<typeof updatesHost>
}
