import { rpcError } from '../kernel/rpc-error.js'
import type { ReverseCalls } from './link-deps.js'

export type ReverseHandler = (machine: { id: string; name: string }, params: unknown, signal: AbortSignal) => Promise<unknown>

export class ReverseCallTable {
  private readonly groups: { what: string; names: string[] }[] = []
  private readonly handlers = new Map<string, ReverseHandler>()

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

const inSeries = (names: readonly string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)

export function readCall<T>(parsed: { success: true; data: T } | { success: false }): T {
  if (!parsed.success) throw rpcError('Not a call this computer reads')
  return parsed.data
}
