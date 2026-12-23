import type { Miniapps } from '../port.js'
import type { MiniappHookPort } from '../../sessions/port.js'
import type { UsedIn } from '../used-in/port.js'

export type HooksDeps = {
  readonly miniapps: Pick<Miniapps, 'hooksAt' | 'call'>
  readonly usedIn: Pick<UsedIn, 'isOnFor'>
}

export type MiniappHooks = MiniappHookPort & {
  readonly offText: (miniappName: string) => string
  readonly unreachedText: (miniappName: string) => string
}
