import type { UsedInStore } from './port.js'
import { UsedIn } from './used-in.js'

export type { MiniappIdent, UsedInChange, UsedInStore } from './port.js'

export function wire(settings: UsedInStore): UsedIn {
  return new UsedIn(settings)
}
