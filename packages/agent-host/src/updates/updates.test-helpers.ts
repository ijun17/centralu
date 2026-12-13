import type { UpdateStatus } from '@cc/protocol'
import { UpdateService, type UpdateServiceOptions } from './updates.js'
import { OFFLINE_UPDATES_ENV, offlineUpdateMachine, type UpdateMachine } from './updates-machine.js'

export const TEST_HOST_ENV: Record<string, string> = { CI: '1', [OFFLINE_UPDATES_ENV]: '1' }

export function isolatedUpdateService(publish: (status: UpdateStatus) => void = () => {}, deps: Partial<UpdateMachine> & UpdateServiceOptions = {}): UpdateService {
  return new UpdateService(publish, { ...offlineUpdateMachine, ...deps })
}

export { AgentVersionService } from './agent-versions.js'
export { UpdateApplyBroker } from './update-apply.js'
export { recordUpdateCut, UpdateResumeLists, type UpdateResumeFolder } from './update-resume.js'
export { updateNote } from './update-stopped.js'
export { hostUpdateService, UpdateService } from './updates.js'
export { memoryUpdateFolder } from './update-resume.test-helpers.js'
export { OFFLINE_UPDATES_ENV } from './updates-machine.js'
