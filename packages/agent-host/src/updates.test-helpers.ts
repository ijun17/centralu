import type { UpdateStatus } from '@cc/protocol'
import { offlineUpdateMachine, UpdateService, type UpdateMachine, type UpdateServiceOptions } from './updates.js'

/**
 * The update service of a test that is not about what the machine offers (#2299): `offlineUpdateMachine`, unless the test
 * gives its own seams. The service takes these as required (`UpdateMachine`), so the real ones are the host's alone (`hostUpdateService`).
 */
export function isolatedUpdateService(publish: (status: UpdateStatus) => void = () => {}, deps: Partial<UpdateMachine> & UpdateServiceOptions = {}): UpdateService {
  return new UpdateService(publish, { ...offlineUpdateMachine, ...deps })
}
