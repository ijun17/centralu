import { gitRemoteKey } from '@cc/protocol'
import type { CannotCopy } from '../start-facts.js'

/**
 * How a place gets its project's content (#2677): what the machine is sent to make it, or why the project cannot be copied
 * that way. `key`: the repository as an answer may show it (`gitRemoteKey`), never the address, which can carry a token
 */
export type PlaceCopy = { git: string; key: string } | { cannot: CannotCopy }

/**
 * The method a place is made by (owner 2026-12-12): a clone of the project's `origin`, then a new branch; no setting or agent argument picks it.
 * An http(s) origin goes with no user or password in it (owner 2026-12-12, #2677 Q-A): the machine clones with its own sign-in, and with none
 * its clone fails in its own words. An ssh `user@` is how ssh signs in, not a secret, and stays
 */
export function cloneOfOrigin(remote: { isRepo: boolean; origin: string | null }): PlaceCopy {
  if (!remote.isRepo) return { cannot: 'not_git' }
  if (!remote.origin) return { cannot: 'no_origin' }
  const key = gitRemoteKey(remote.origin)
  return key ? { git: remote.origin.replace(/^(https?:\/\/)[^/?#]*@/i, '$1'), key } : { cannot: 'local_origin' }
}
