import { randomBytes } from 'node:crypto'
import type { Store } from '../dev-services/store.js'
import { HUB_SELF_KEY } from '../dev-services/store/store-keys.js'

const HUB_SELF_ID = /^hub-[0-9a-f]{8}$/

export function hubSelfId(store: Store): string {
  const kept = store.settings.appSetting(HUB_SELF_KEY)
  if (kept && HUB_SELF_ID.test(kept)) return kept
  const made = `hub-${randomBytes(4).toString('hex')}`
  store.settings.updateAppSetting(HUB_SELF_KEY, (current) => (current !== null && HUB_SELF_ID.test(current) ? current : made))
  return store.settings.appSetting(HUB_SELF_KEY) ?? made
}
