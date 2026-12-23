import { appKeyOf } from '@cc/protocol'
import { fireWith } from './fire.js'
import { offText } from './hook-texts.js'
import type { AddonHooks, HooksDeps } from './port.js'

export type { AddonHooks, HooksDeps } from './port.js'

export function wire(deps: HooksDeps): AddonHooks {
  const { addons, usedIn } = deps
  return {
    fire: fireWith(deps),
    isOn: (point, addon, project) => addons.hooksAt(point).some((h) => appKeyOf(h.addon) === addon && usedIn.isOnFor(h.addon, project)),
    offText,
  }
}
