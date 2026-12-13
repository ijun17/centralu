import { gitRemoteKey } from '@cc/protocol'
import type { CannotCopy } from '../start-facts.js'

export type PlaceCopy = { git: string; key: string } | { cannot: CannotCopy }

export function cloneOfOrigin(remote: { isRepo: boolean; origin: string | null }): PlaceCopy {
  if (!remote.isRepo) return { cannot: 'not_git' }
  if (!remote.origin) return { cannot: 'no_origin' }
  const key = gitRemoteKey(remote.origin)
  return key ? { git: remote.origin.replace(/^(https?:\/\/)[^/?#]*@/i, '$1'), key } : { cannot: 'local_origin' }
}
