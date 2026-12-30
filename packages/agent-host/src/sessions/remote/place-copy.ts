import { gitRemoteKey } from '@cc/protocol'
import type { CannotCopy } from '../start-facts.js'

export type PlaceCopy = { git: string } | { cannot: CannotCopy }

export function cloneOfOrigin(remote: { isRepo: boolean; origin: string | null }): PlaceCopy {
  if (!remote.isRepo) return { cannot: 'not_git' }
  if (!remote.origin) return { cannot: 'no_origin' }
  return gitRemoteKey(remote.origin) ? { git: remote.origin.replace(/^(https?:\/\/)[^/?#]*@/i, '$1') } : { cannot: 'local_origin' }
}
