import { parseTolerant, RpcMethods, type RpcResult } from '@cc/protocol'
import { rpcError } from '../kernel/rpc-error.js'
import type { RpcHandler } from '../links/router.js'
import { REPORT_MAX_BYTES } from './report-files.js'

export type ReportDocument = RpcResult<'reports.document'>

const KEEP_BYTES = 2 * REPORT_MAX_BYTES

export class LinkedReportPages {
  private readonly kept = new Map<string, { page: Buffer; modifiedAt?: number }>()

  constructor(private readonly call: RpcHandler) {}

  async load(machine: string, id: string, modifiedAt?: number): Promise<ReportDocument['refused']> {
    if (modifiedAt !== undefined && this.held(machine, id, modifiedAt)) return null
    const { html, refused } = await this.fetch(machine, id, modifiedAt)
    return html === null ? (refused ?? 'gone') : null
  }

  async html(machine: string, id: string, modifiedAt?: number): Promise<string | null> {
    const page = this.held(machine, id, modifiedAt)
    return page ? page.toString('utf8') : (await this.fetch(machine, id, modifiedAt)).html
  }

  private held(machine: string, id: string, modifiedAt?: number): Buffer | null {
    const hit = this.kept.get(`${machine}\n${id}`)
    return hit && hit.modifiedAt === modifiedAt ? hit.page : null
  }

  private async fetch(machine: string, id: string, modifiedAt?: number): Promise<ReportDocument> {
    const d = parseTolerant(RpcMethods['reports.document'].result, await this.call('reports.document', { id, machine }))
    if (!d) throw rpcError('Reports on that machine need the same Centralu version as this one')
    const key = `${machine}\n${id}`
    this.kept.delete(key)
    if (d.html !== null) this.kept.set(key, { page: Buffer.from(d.html, 'utf8'), modifiedAt })
    let room = KEEP_BYTES
    for (const [each, { page }] of [...this.kept].reverse()) {
      room -= page.length
      if (room < 0) this.kept.delete(each)
    }
    return d
  }
}
