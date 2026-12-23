import type { UsedInStore } from './port.js'
import { UsedIn } from './used-in.js'

export type { AddonIdent, UsedInChange, UsedInStore } from './port.js'
export { DECLARATIONS } from './rpc.js'

export function wire(settings: UsedInStore): UsedIn {
  return new UsedIn(settings)
}
