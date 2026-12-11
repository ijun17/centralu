import { gitRemoteKey } from '@cc/protocol'

/** Why a place's method cannot copy a project, as the start's refusal says (`RemoteStartTexts.cannotCopy`) */
export type CannotCopy = 'not_git' | 'no_origin' | 'local_origin'

/**
 * How a place gets its project's content (#2677): what the machine is sent to make it, or why the project cannot be copied
 * that way. `key`: the repository as an answer may show it (`gitRemoteKey`), never the address, which can carry a token
 */
export type PlaceCopy = { git: string; key: string } | { cannot: CannotCopy }

/** The method a place is made by (owner 2026-12-12): a clone of the project's `origin`, then a new branch; no setting or agent argument picks it */
export function cloneOfOrigin(remote: { isRepo: boolean; origin: string | null }): PlaceCopy {
  if (!remote.isRepo) return { cannot: 'not_git' }
  if (!remote.origin) return { cannot: 'no_origin' }
  const key = gitRemoteKey(remote.origin)
  return key ? { git: remote.origin, key } : { cannot: 'local_origin' }
}
