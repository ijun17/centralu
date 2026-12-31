import { RpcMethods, errorMessage, parseRpcResult, type RpcMethodName, type RpcParams, type RpcResult } from '@cc/protocol'
import type { CallContext } from '../transport/server.js'

export type WindowRpc = (method: string, params: unknown, ctx?: CallContext) => Promise<unknown>

export const WINDOW_METHODS = [
  'prefs.get',
  'prefs.set',
  'themes.list',
  'themes.save',
  'themes.remove',
  'agents.sleepPolicy',
  'agents.setSleepPolicy',
  'updates.status',
  'updates.setAuto',
  'updates.setAutoApply',
  'agents.versions',
  'agents.setAutoApplyVersions',
  'agents.applyVersions',
  'trash.list',
  'trash.restoreSubagentSteps',
  'subagents.usage',
  'subagents.trash',
  'trash.purge',
  'trash.purgeSubagentSteps',
  'trash.purgeRuns',
  'projects.list',
  'projects.setTrusted',
  'miniapps.list',
  'machines.list',
  'sessions.list',
  'sessions.rename',
  'sessions.setStarred',
  'agents.clearBackgroundTasks',
  'agents.detect',
  'agents.usage',
  'agents.models',
  'projects.gitStatus',
  'projects.origin',
  'files.search',
  'miniapps.restart',
  'miniapps.versions',
  'miniapps.restoreVersion',
  'miniapps.check',
  'miniapps.runs',
  'miniapps.errors',
  'miniapps.usage',
  'reports.list',
] as const satisfies readonly RpcMethodName[]

export type WindowMethod = (typeof WINDOW_METHODS)[number]

export function issuesOf(error: { issues: readonly { path: PropertyKey[]; message: string }[] }): string {
  return error.issues.map((i) => `${i.path.map(String).join('.') || '(value)'}: ${i.message}`).join('; ')
}

export async function callWindow<M extends WindowMethod>(rpc: WindowRpc, method: M, params: RpcParams<M>): Promise<RpcResult<M>> {
  if (!(WINDOW_METHODS as readonly string[]).includes(method)) throw new Error(`${method} is not one of the methods the Assistant calls`)
  const checked = RpcMethods[method].params.safeParse(params)
  if (!checked.success) throw new Error(issuesOf(checked.error))
  return parseRpcResult(method, await rpc(method, checked.data))
}

export type WindowCalls<M extends WindowMethod> = <K extends M>(method: K, params: RpcParams<K>) => Promise<RpcResult<K>>

export type WindowPort<M extends WindowMethod> = () => WindowCalls<M> | null

export function windowCalls(rpc: WindowRpc): WindowCalls<WindowMethod> {
  return (method, params) => callWindow(rpc, method, params)
}

export async function mergedRows<T>(answer: Promise<T[] | { list: T[]; unreached?: { name: string }[] }>): Promise<{ list: T[]; away: string[] }> {
  const r = await answer
  return Array.isArray(r) ? { list: r, away: [] } : { list: r.list, away: (r.unreached ?? []).map((m) => m.name) }
}

export async function withWindow<C, A>(calls: C | null, noWindow: string, run: (calls: C) => Promise<A>): Promise<A | { ok: false; error: string }> {
  if (!calls) return { ok: false, error: noWindow }
  try {
    return await run(calls)
  } catch (e) {
    return { ok: false, error: errorMessage(e) }
  }
}
