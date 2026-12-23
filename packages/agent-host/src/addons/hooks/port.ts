import type { ExternalApps } from '../../apps/port.js'
import type { HookPort } from '../../sessions/port.js'
import type { UsedIn } from '../used-in/port.js'

export type HooksDeps = {
  readonly addons: Pick<ExternalApps, 'hooksAt' | 'call'>
  readonly usedIn: Pick<UsedIn, 'isOnFor'>
}

export type AddonHooks = {
  readonly fire: HookPort
  readonly offText: (addonName: string) => string
}
