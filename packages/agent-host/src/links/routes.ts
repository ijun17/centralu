import type { RpcMethodName } from '@cc/protocol'
import { isObj, type Obj } from '../kernel/json-value.js'
import type { Qualifier } from './qualifier.js'

type ParamsFix = (p: Record<string, unknown>, q: Qualifier) => Record<string, unknown>
export type ResultFix = (r: unknown, q: Qualifier) => unknown

export type Route =
  | { kind: 'hub' }
  | { kind: 'internal' }
  | { kind: 'merge' }
  | { kind: 'session'; params?: ParamsFix; result?: ResultFix }
  | { kind: 'project'; key?: string; params?: ParamsFix; result?: ResultFix; orMachine?: boolean; leasedHere?: boolean }
  | { kind: 'terminal'; result?: ResultFix }
  | { kind: 'machine'; result?: ResultFix; sharesAccount?: boolean }
  | { kind: 'view'; keys: readonly string[]; result?: ResultFix; orMachine?: boolean; thenHere?: boolean }
  | { kind: 'noRemote'; key: 'sessionId' | 'projectId'; refuse?: () => unknown }
  | { kind: 'chain'; result?: ResultFix; params?: ParamsFix }

export const session = (result?: ResultFix, params?: ParamsFix): Route => ({ kind: 'session', result, params })
export const project = (result?: ResultFix, params?: ParamsFix): Route => ({ kind: 'project', result, params })
export const view = (keys: readonly string[], result?: ResultFix): Route => ({ kind: 'view', keys, result })
export const app = (result?: ResultFix): Route => ({ kind: 'project', orMachine: true, result })
export const HUB: Route = { kind: 'hub' }
export const INTERNAL: Route = { kind: 'internal' }
export const MERGE: Route = { kind: 'merge' }

export const fields =
  (fix: Readonly<Record<string, ResultFix>>): ResultFix =>
  (r, q) => {
    if (!isObj(r)) return r
    const out: Obj = { ...r }
    for (const [k, f] of Object.entries(fix)) if (k in r) out[k] = f(r[k], q)
    return out
  }
export const each =
  (fix: ResultFix): ResultFix =>
  (r, q) =>
    Array.isArray(r) ? r.map((x) => fix(x, q)) : r

export const id: ResultFix = (r, q) => q.maybeId(r)
export const sessionInfo: ResultFix = (r, q) => q.session(r)
export const sessionResult: ResultFix = (r, q) => q.sessionResult(r)
export const messages: ResultFix = (r, q) => q.messages(r)
export const projectInfo: ResultFix = (r, q) => q.project(r)
export const terminal: ResultFix = (r, q) => q.terminal(r)
export const run: ResultFix = (r, q) => q.run(r)
export const appInfo: ResultFix = (r, q) => q.app(r)
export const historyResult: ResultFix = (r, q) => {
  if (!isObj(r) || (r.by !== 'session' && r.by !== 'project') || !Array.isArray(r.rows)) return r
  return {
    ...r,
    rows: r.rows.map((row: unknown) =>
      isObj(row) && typeof row.key === 'string' && row.key !== '*' && row.key !== 'none' ? { ...row, key: q.id(row.key) } : row,
    ),
  }
}
export const usageResult = fields({ cache: fields({ windows: each(fields({ sessions: each(fields({ sessionId: id })) })) }) })

const SCRIPT_TEXT_CALLS = ['agents.createSession', 'agents.send'] as const satisfies readonly RpcMethodName[]
export type ScriptTextCall = (typeof SCRIPT_TEXT_CALLS)[number]
export const SCRIPT_TEXT: ReadonlySet<string> = new Set<RpcMethodName>(SCRIPT_TEXT_CALLS)
