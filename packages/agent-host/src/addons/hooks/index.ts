import { fireWith } from './fire.js'
import { offText } from './hook-texts.js'
import type { AddonHooks, HooksDeps } from './port.js'

export type { AddonHooks, HooksDeps } from './port.js'

export function wire(deps: HooksDeps): AddonHooks {
  return { fire: fireWith(deps), offText }
}
