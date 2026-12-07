import { rpcError } from '../kernel/rpc-error.js'
import type { ReverseCalls } from './link-deps.js'

/** One call a linked machine makes on this computer: the link's machine, the call's parameters as sent, and its signal */
export type ReverseHandler = (machine: { id: string; name: string }, params: unknown, signal: AbortSignal) => Promise<unknown>

/**
 * What the hub answers a linked machine's call with (#550, the reverse direction, docs/plans/remote-hub.md §12.7): an
 * allowlist, which the modules that answer fill as they are wired (mail: `mailReverse`, apps: `appsReverse`). Nothing else a
 * machine sends reaches this host: not an RPC method, not a read of a session, not the router; the machine is the link's own
 * (`LinkedMachineConnection`), never what the call says. A name no module registered is "Unknown method"
 */
export class ReverseCallTable {
  private readonly groups: { what: string; names: string[] }[] = []
  private readonly handlers = new Map<string, ReverseHandler>()

  /**
   * `what` names the group in the unknown-method answer ("mail", "its apps"), before the methods it registers. A name another
   * module registered is refused before any is taken: an allowlist with two answers for one call is a wiring mistake
   */
  onReverse(what: string, handlers: Readonly<Record<string, ReverseHandler>>): void {
    const taken = Object.keys(handlers).filter((name) => this.handlers.has(name))
    if (taken.length) throw new Error(`Reverse calls registered twice: ${taken.join(', ')}`)
    this.groups.push({ what, names: Object.keys(handlers) })
    for (const [name, handle] of Object.entries(handlers)) this.handlers.set(name, handle)
  }

  readonly answer: ReverseCalls = async (machine, method, params, signal) => {
    const handle = this.handlers.get(method)
    if (handle) return handle(machine, params, signal)
    const asks = this.groups.map((g) => `${g.what} with ${inSeries(g.names)}`)
    throw rpcError(`Unknown method: ${method}. A linked machine may ask this computer ${asks.length ? asks.join(', and ') : 'nothing'}.`)
  }
}

/** `a`, `a and b`, `a, b and c` */
const inSeries = (names: readonly string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)

/** A call's parameters as the schema read them, or the refusal of a call this computer does not read */
export function readCall<T>(parsed: { success: true; data: T } | { success: false }): T {
  if (!parsed.success) throw rpcError('Not a call this computer reads')
  return parsed.data
}
