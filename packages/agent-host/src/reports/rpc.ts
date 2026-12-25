import type { RpcParams } from '@cc/protocol'
import { requireService } from '../kernel/rpc-error.js'
import { HUB, MERGE, session } from '../links/routes.js'
import { declare, type Declaration } from '../rpc/declare.js'
import type { ReportFrame, Reports } from './reports.js'

type ReportsContext = { reports?: Reports }

const reportsOf = ({ reports }: ReportsContext) => requireService(reports, 'Reports are unavailable')

async function frameFor(reports: Reports, { id, hostOrigin, capture, machine, modifiedAt, mode, print }: RpcParams<'reports.frame'>): Promise<ReportFrame> {
  const look = { mode, print }
  const frame = machine === undefined ? reports.frame(id, hostOrigin, capture, look) : await reports.linkedFrame(machine, id, hostOrigin, capture, modifiedAt, look)
  return print ? { ...frame, prints: true } : frame
}

export const DECLARATIONS: readonly Declaration<ReportsContext>[] = [
  declare('reports.list', { rights: 'everyday', route: MERGE, handler: async (_p, c) => reportsOf(c).list() }),
  declare('reports.resolve', { rights: 'everyday', route: session((r, q) => q.report(r)), handler: async (p, c) => reportsOf(c).resolve(p.sessionId, p.path) }),
  declare('reports.frame', { rights: 'everyday', route: HUB, handler: async (p, c) => frameFor(reportsOf(c), p) }),
  declare('reports.document', { rights: 'everyday', route: { kind: 'machine' }, handler: async (p, c) => reportsOf(c).documentHtml(p.id) }),
  declare('reports.preview', { rights: 'everyday', route: { kind: 'machine' }, handler: async (p, c) => reportsOf(c).preview(p.id) }),
  declare('reports.savePreview', { rights: 'everyday', route: { kind: 'machine' }, handler: async (p, c) => reportsOf(c).savePreview(p.id, p.modifiedAt, p.png) }),
  declare('reports.folder', { rights: 'everyday', route: HUB, handler: async (p, c) => reportsOf(c).folder(p.id) }),
]
