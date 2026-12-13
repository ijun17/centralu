import type { CallContext } from './transport/server.js'
import { RpcMethods, type ToolName } from '@cc/protocol'
import type { AgentAdapter } from './adapters/contract.js'
import type { Rights } from './transport/method-rights.js'
import type { Route } from './links/routes.js'
import { rpcError } from './kernel/rpc-error.js'
import { createUiCrashLog } from './ui-crash-log.js'
import type { Declaration } from './rpc/declare.js'
import type { HostMembers, RpcMembers, RpcServices, WholeHostContext } from './rpc/whole-host.js'
import { DECLARATIONS as sessions } from './sessions/index.js'
import { DECLARATIONS as projects } from './projects/index.js'
import { DECLARATIONS as mail } from './mail/index.js'
import { DECLARATIONS as apps } from './apps/index.js'
import { DECLARATIONS as machines } from './machines/index.js'
import { DECLARATIONS as preferences } from './preferences/index.js'
import { DECLARATIONS as updates } from './updates/index.js'
import { DECLARATIONS as usage } from './usage/index.js'
import { DECLARATIONS as terminal } from './terminal/index.js'
import { DECLARATIONS as tools } from './rpc/tools.js'
import { DECLARATIONS as window } from './rpc/window.js'
import { DECLARATIONS as host } from './rpc/host.js'

export const DECLARATIONS: readonly Declaration<WholeHostContext>[] = [
  ...sessions,
  ...projects,
  ...mail,
  ...apps,
  ...machines,
  ...preferences,
  ...updates,
  ...usage,
  ...terminal,
  ...tools,
  ...window,
  ...host,
]

const BY_METHOD: ReadonlyMap<string, Declaration<WholeHostContext>> = new Map(DECLARATIONS.map((d) => [d.method, d]))

export const METHOD_RIGHTS: ReadonlyMap<string, Rights> = new Map(DECLARATIONS.map((d) => [d.method, d.rights]))

export const ROUTES: ReadonlyMap<string, Route> = new Map(DECLARATIONS.map((d) => [d.method, d.route]))

function rpcMembers(mgr: HostMembers): RpcMembers {
  const { apps, appsModule, archive, assistantSlot, cards, context, externals, handoffs, inputs, layout, mail, preferences, processes, projects, record, remote, sessionSettings, starts, table, toolQueries, toolRegistry, tools, turnContinue, usage, worktree } = mgr
  return { apps, appsModule, archive, assistantSlot, cards, context, externals, handoffs, inputs, layout, mail, prefs: preferences.store, processes, projects, record, remote, sessionSettings, starts, table, toolQueries, toolRegistry, tools, turnContinue, usage, worktree }
}

const SLOW_RPC_MS = 300

export function createRpcHandler(mgr: HostMembers, adapters: Map<ToolName, AgentAdapter>, services: RpcServices = {}) {
  const host: WholeHostContext = { ...services, ...rpcMembers(mgr), adapters, reportUiCrash: createUiCrashLog((line) => console.error(line)) }

  return async (method: string, params: unknown, ctx?: CallContext): Promise<unknown> => {
    const started = Date.now()
    try {
      return await handle(method, params, ctx)
    } finally {
      const ms = Date.now() - started
      if (ms > SLOW_RPC_MS) console.error(`[rpc] slow: ${method} took ${ms} ms`)
    }
  }

  async function handle(method: string, params: unknown, ctx?: CallContext): Promise<unknown> {
    const d = BY_METHOD.get(method)
    if (!d) {
      throw rpcError(`Unknown method: ${method}. This Centralu host does not have it; the window may be from another build.`)
    }
    const result: unknown = await Reflect.apply(d.handler, undefined, [d.raw ? params : RpcMethods[d.method].params.parse(params), host, ctx])

    const checked = RpcMethods[d.method].result.safeParse(result)
    if (!checked.success) {
      const where = checked.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
        .join(' / ')
      throw rpcError(`${method}'s response does not match its declaration — ${where}`)
    }
    return checked.data
  }
}
