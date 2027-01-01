import { parseTolerant, RpcMethods, type RpcResult } from '@cc/protocol'
import { rpcError } from '../kernel/rpc-error.js'
import type { RpcHandler } from '../links/router.js'

export type ReportDocument = RpcResult<'reports.document'>

export const linkedReports = (call: RpcHandler) => async (machine: string, id: string): Promise<ReportDocument> => {
  const d = parseTolerant(RpcMethods['reports.document'].result, await call('reports.document', { id, machine }))
  if (!d) throw rpcError('Reports on that machine need the same Centralu version as this one')
  return d
}
