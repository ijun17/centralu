import type { UpdateStatus } from '@cc/protocol'
import { UpdateService, type UpdateServiceOptions } from './updates.js'
import { OFFLINE_UPDATES_ENV, offlineUpdateMachine, type UpdateMachine } from './updates-machine.js'

/**
 * What every host process a test starts runs with, whatever its stored settings: `CI` keeps it from installing by itself
 * (`installsByDefault`), `OFFLINE_UPDATES_ENV` from reaching the registry or npm at all (#2301)
 */
export const TEST_HOST_ENV: Record<string, string> = { CI: '1', [OFFLINE_UPDATES_ENV]: '1' }

/**
 * The update service of a test that is not about what the machine offers (#2299): `offlineUpdateMachine`, unless the test
 * gives its own seams. The service takes these as required (`UpdateMachine`), so the real ones are the host's alone (`hostUpdateService`).
 */
export function isolatedUpdateService(publish: (status: UpdateStatus) => void = () => {}, deps: Partial<UpdateMachine> & UpdateServiceOptions = {}): UpdateService {
  return new UpdateService(publish, { ...offlineUpdateMachine, ...deps })
}
