import type { RpcMethodName } from '@cc/protocol'
import { isObj } from '../kernel/json-value.js'

const STARTS_NO_PROGRAM: ReadonlySet<string> = new Set<RpcMethodName>([
  'sessions.list',
  'grid.get',
  'agents.known',
  'prefs.get',
  'apps.list',
  'themes.list',
  'machines.list',
  'workspace.load',
])

export function answeredBeforeThePathIsKnown(method: string, params: unknown): boolean {
  if (method === ('projects.list' satisfies RpcMethodName)) return isObj(params) && params.withoutGit === true
  return STARTS_NO_PROGRAM.has(method)
}
