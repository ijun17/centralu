import type { CallContext } from './transport/server.js'
import { RpcMethods, type ToolName } from '@cc/protocol'
import type { HostSessionManager } from './host-session-manager.js'
import type { AgentAdapter } from './adapters/contract.js'
import type { Rights } from './transport/method-rights.js'
import type { Route } from './links/routes.js'
import { rpcError } from './kernel/rpc-error.js'
import { createUiCrashLog } from './ui-crash-log.js'
import type { Declaration } from './rpc/declare.js'
import type { RpcServices, WholeHostContext } from './rpc/whole-host.js'
import { DECLARATIONS as sessions } from './rpc/sessions/rpc.js'
import { DECLARATIONS as sessionCards } from './rpc/sessions/cards/rpc.js'
import { DECLARATIONS as sessionArchive } from './rpc/sessions/archive/rpc.js'
import { DECLARATIONS as sessionHandoff } from './rpc/sessions/handoff/rpc.js'
import { DECLARATIONS as sessionContext } from './sessions/context/index.js'
import { DECLARATIONS as sessionWorktree } from './rpc/sessions/worktree/rpc.js'
import { DECLARATIONS as sessionAssistant } from './rpc/sessions/assistant/rpc.js'
import { DECLARATIONS as sessionRemote } from './rpc/sessions/remote/rpc.js'
import { DECLARATIONS as projects } from './rpc/projects/rpc.js'
import { DECLARATIONS as workspace } from './rpc/projects/workspace/rpc.js'
import { DECLARATIONS as mail } from './rpc/mail/rpc.js'
import { DECLARATIONS as apps } from './rpc/apps/rpc.js'
import { DECLARATIONS as machines } from './rpc/machines/rpc.js'
import { DECLARATIONS as preferences } from './rpc/preferences/rpc.js'
import { DECLARATIONS as updates } from './rpc/updates/rpc.js'
import { DECLARATIONS as usage } from './rpc/usage/rpc.js'
import { DECLARATIONS as terminal } from './rpc/terminal/rpc.js'
import { DECLARATIONS as tools } from './rpc/tools.js'
import { DECLARATIONS as window } from './rpc/window.js'
import { DECLARATIONS as host } from './rpc/host.js'

/**
 * Every RPC method of the host, each declared once by the module that owns it (docs/architecture.md §2, the plan's owners).
 * A test holds them to exactly the protocol's methods
 */
export const DECLARATIONS: readonly Declaration<WholeHostContext>[] = [
  ...sessions,
  ...sessionCards,
  ...sessionArchive,
  ...sessionHandoff,
  ...sessionContext,
  ...sessionWorktree,
  ...sessionAssistant,
  ...sessionRemote,
  ...projects,
  ...workspace,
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

/** What the limited credential may do with each method (transport/method-rights.ts), as the transport is given it */
export const METHOD_RIGHTS: ReadonlyMap<string, Rights> = new Map(DECLARATIONS.map((d) => [d.method, d.rights]))

/** How each method reaches a linked machine (links/routes.ts), as the router is given it */
export const ROUTES: ReadonlyMap<string, Route> = new Map(DECLARATIONS.map((d) => [d.method, d.route]))

/** RPC routing. Parameters are validated exactly once, at the boundary (docs/protocol.md §4) */
export function createRpcHandler(mgr: HostSessionManager, adapters: Map<ToolName, AgentAdapter>, services: RpcServices = {}) {
  const host: WholeHostContext = { ...services, mgr, adapters, reportUiCrash: createUiCrashLog((line) => console.error(line)) }

  return async (method: string, params: unknown, ctx?: CallContext): Promise<unknown> => {
    const d = BY_METHOD.get(method)
    // Also the answer to a method this protocol retired (docs/protocol.md §3.2). Not retryable: asking again gets the same answer
    if (!d) {
      throw rpcError(`Unknown method: ${method}. This Centralu host does not have it; the window may be from another build.`)
    }
    /*
     * Parsed here, once, by the method's own schema, before anything of the handler runs: a failure is the ZodError a handler
     * parsing for itself threw. A `raw` declaration's handler gets them as sent (rpc/declare.ts).
     * The limited credential's rights were judged before this (transport/server.ts), on the parameters as sent.
     */
    const result: unknown = await Reflect.apply(d.handler, undefined, [d.raw ? params : RpcMethods[d.method].params.parse(params), host, ctx])

    /*
     * Checks that what is sent out matches its declared shape: result schemas that are never run against the runtime are documentation
     * only, and the wire diverged from them (the effort field lost, the Codex model shape). A schema is checked against a real host
     * (`pnpm smoke:schemas`) before it is enforced, as a wrong one would kill a working feature. It throws, as a malformed response
     * sent through shows up oddly on screen with no way to tell where it went wrong; this is the closest point to where it happened
     */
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
