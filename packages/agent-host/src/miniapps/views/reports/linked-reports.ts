import { parseTolerant, RpcMethods, type RpcResult } from '@cc/protocol'
import { rpcError } from '../../../kernel/rpc-error.js'
import type { RpcHandler } from '../../../links/router.js'

export type ReportDocument = RpcResult<'reports.document'>

const KEEP_MS = 15_000

const KEEP_CAP = 4

export class LinkedReportPages {
  private readonly kept = new Map<string, { html: string; at: number }>()

  constructor(
    private readonly call: RpcHandler,
    private readonly now: () => number,
  ) {}

  async load(machine: string, id: string): Promise<ReportDocument['refused']> {
    const d = await this.fetch(machine, id)
    if (d.html === null) return d.refused ?? 'gone'
    this.keep(machine, id, d.html)
    return null
  }

  async html(machine: string, id: string): Promise<string | null> {
    const hit = this.kept.get(`${machine}\n${id}`)
    if (hit && this.now() - hit.at < KEEP_MS) return hit.html
    const d = await this.fetch(machine, id)
    if (d.html !== null) this.keep(machine, id, d.html)
    return d.html
  }

  private async fetch(machine: string, id: string): Promise<ReportDocument> {
    const d = parseTolerant(RpcMethods['reports.document'].result, await this.call('reports.document', { id, machine }))
    if (!d) throw rpcError('Reports on that machine need the same Centralu version as this one')
    return d
  }

  private keep(machine: string, id: string, html: string): void {
    const key = `${machine}\n${id}`
    this.kept.delete(key)
    this.kept.set(key, { html, at: this.now() })
    for (const old of this.kept.keys()) {
      if (this.kept.size <= KEEP_CAP) break
      this.kept.delete(old)
    }
  }
}
