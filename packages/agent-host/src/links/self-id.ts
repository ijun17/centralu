import { randomBytes } from 'node:crypto'
import type { Store } from '../dev-services/store.js'
import { HUB_SELF_KEY } from '../dev-services/store/store-keys.js'

/**
 * This computer's id as a hub (#550): made once and kept in its store, so a machine it links to knows it again after
 * a restart or a reconnect. A setting the previous build never reads, so it needs no migration. Shaped as a machine id,
 * since the machine qualifies this hub's project ids with it. It is also the host id in every mail id and address.
 */
const HUB_SELF_ID = /^hub-[0-9a-f]{8}$/

export function hubSelfId(store: Store): string {
  const kept = store.settings.appSetting(HUB_SELF_KEY)
  if (kept && HUB_SELF_ID.test(kept)) return kept
  const made = `hub-${randomBytes(4).toString('hex')}`
  /*
   * Written under the write lock, keeping an id another host wrote since the read above: during a swap two hosts on one
   * store can both find none, and both would otherwise keep their own (every mail address made under the losing id would
   * then name a host that is not this one). Read back, so both answer with the one that was kept
   */
  store.settings.updateAppSetting(HUB_SELF_KEY, (current) => (current !== null && HUB_SELF_ID.test(current) ? current : made))
  return store.settings.appSetting(HUB_SELF_KEY) ?? made
}
