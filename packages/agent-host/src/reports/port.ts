import type { RpcHandler } from '../links/router.js'
import type { ReportsDeps } from './reports.js'

export type { Reports } from './reports.js'

export type ReportsModuleDeps = Omit<ReportsDeps, 'os' | 'root' | 'previews' | 'linked'> & { dataRoot: string; call: RpcHandler }
