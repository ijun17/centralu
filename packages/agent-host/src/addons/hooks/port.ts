import type { ExternalApps } from '../port.js'
import type { AddonHookPort } from '../../sessions/port.js'
import type { UsedIn } from '../used-in/port.js'

export type HooksDeps = {
  readonly addons: Pick<ExternalApps, 'hooksAt' | 'call'>
  readonly usedIn: Pick<UsedIn, 'isOnFor'>
}

export type AddonHooks = AddonHookPort & {
  readonly offText: (addonName: string) => string
}
