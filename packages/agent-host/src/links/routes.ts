import type { RpcMethodName } from '@cc/protocol'
import { isObj, type Obj } from '../kernel/json-value.js'
import type { Qualifier } from './qualifier.js'

/**
 * How every RPC method reaches a linked machine (docs/plans/remote-hub.md §5). Each method's route is in its declaration
 * (rpc/declare.ts), which has no default, and a test holds the declarations to every protocol method: forwarding a new call
 * by accident, or keeping on the hub one that names a remote session, would both be silent. The router is given the routes.
 *   hub / internal   the hub's own host whatever the parameters say / its own agents' callbacks, never across a link
 *   session, project, terminal   the machine named by the id's prefix (`sessionId`, `projectId`/`key`, `terminalId`); null project: the hub's
 *   machine / merge   the optional `machine` parameter, the hub when absent / every reachable machine, combined by the router
 *   view   an app view's call, named by several ids (`keys`): the machine any names; ids of two machines, or of a machine and the hub, are refused: a view reaches only its own machine (plan §11)
 *   noRemote   like `session`/`project`, refused for a remote one: the answer is a path for this computer's OS
 *   chain   the machine named by `id`'s prefix when a mail id follows it (#2268; a hub's own id is shaped as a machine id too); the hub's own otherwise
 * `params` turns the hub's parameters into the remote's; `result` turns the answer into the hub's terms (`fields`, `each`).
 */

type ParamsFix = (p: Record<string, unknown>, q: Qualifier) => Record<string, unknown>
type ResultFix = (r: unknown, q: Qualifier) => unknown

export type Route =
  | { kind: 'hub' }
  | { kind: 'internal' }
  | { kind: 'merge' }
  | { kind: 'session'; params?: ParamsFix; result?: ResultFix }
  /** `orMachine`: with no project, the optional `machine` parameter names the machine (a user-folder app of it) */
  | { kind: 'project'; key?: string; params?: ParamsFix; result?: ResultFix; orMachine?: boolean }
  | { kind: 'terminal'; result?: ResultFix }
  /** `sharesAccount`: a tool logged in to the same account here and there reads its limits once, on the hub (`agents.usage`, #726) */
  | { kind: 'machine'; result?: ResultFix; sharesAccount?: boolean }
  | { kind: 'view'; keys: readonly string[]; result?: ResultFix; orMachine?: boolean }
  | { kind: 'noRemote'; key: 'sessionId' | 'projectId'; refuse?: () => unknown }
  | { kind: 'chain'; result?: ResultFix; params?: ParamsFix }

export const session = (result?: ResultFix, params?: ParamsFix): Route => ({ kind: 'session', result, params })
export const project = (result?: ResultFix, params?: ParamsFix): Route => ({ kind: 'project', result, params })
export const view = (keys: readonly string[], result?: ResultFix): Route => ({ kind: 'view', keys, result })
/** An app's own call: by its project, or for a linked machine's user-folder app by the optional `machine` (plan §11.9) */
export const app = (result?: ResultFix): Route => ({ kind: 'project', orMachine: true, result })
export const HUB: Route = { kind: 'hub' }
export const INTERNAL: Route = { kind: 'internal' }
export const MERGE: Route = { kind: 'merge' }

/**
 * An answer object with the named fields rewritten, by the rule the qualifier's own rewrites follow (qualifier.ts): what
 * is not an object, and a field it does not have, passes as it is, for the window to parse through the method's schema (#850)
 */
export const fields =
  (fix: Readonly<Record<string, ResultFix>>): ResultFix =>
  (r, q) => {
    if (!isObj(r)) return r
    const out: Obj = { ...r }
    for (const [k, f] of Object.entries(fix)) if (k in r) out[k] = f(r[k], q)
    return out
  }
/** Each item of a list rewritten the same way; anything else passes as it is */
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
/** A linked machine's rows keyed by session or project name ids of its own: the hub qualifies them like any other id */
export const historyResult: ResultFix = (r, q) => {
  if (!isObj(r) || (r.by !== 'session' && r.by !== 'project') || !Array.isArray(r.rows)) return r
  return {
    ...r,
    rows: r.rows.map((row: unknown) =>
      // `*` (the others) and `none` (no project) are not ids
      isObj(row) && typeof row.key === 'string' && row.key !== '*' && row.key !== 'none' ? { ...row, key: q.id(row.key) } : row,
    ),
  }
}
// The sessions the cache figures name are the remote's, so the hub's screen can open them (docs/agent-host/prompt-cache.md)
export const usageResult = fields({ cache: fields({ windows: each(fields({ sessions: each(fields({ sessionId: id })) })) }) })

/**
 * The calls whose text a host stores as a script's when the limited credential sends it (#1468). The mark is written from the
 * connection, and a linked machine sees only the hub's own link, so it would store the text as the person's: router.ts refuses a
 * script's such call to a machine. `scriptAuthor` (rpc/sessions/rpc.ts) is typed to take one of these names, so a caller has to name one; the
 * tie is in the types only (a listed name with no caller, or a caller naming another call, is not flagged)
 */
const SCRIPT_TEXT_CALLS = ['agents.createSession', 'agents.send'] as const satisfies readonly RpcMethodName[]
export type ScriptTextCall = (typeof SCRIPT_TEXT_CALLS)[number]
export const SCRIPT_TEXT: ReadonlySet<string> = new Set<RpcMethodName>(SCRIPT_TEXT_CALLS)
