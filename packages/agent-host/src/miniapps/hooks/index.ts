import { appKeyOf } from '@cc/protocol'
import { fireWith } from './fire.js'
import { offText, unreachedText } from './hook-texts.js'
import type { MiniappHooks, HooksDeps } from './port.js'

export type { MiniappHooks, HooksDeps } from './port.js'

export function wire(deps: HooksDeps): MiniappHooks {
  const { miniapps, usedIn } = deps
  return {
    fire: fireWith(deps),
    isOn: (point, miniapp, project) => miniapps.hooksAt(point, { fresh: true }).some((h) => appKeyOf(h.miniapp) === miniapp && usedIn.isOnFor(h.miniapp, project)),
    offText,
    unreachedText,
  }
}
