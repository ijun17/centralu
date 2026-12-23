import { REPORTS_FOLDER } from '../../../adapters/contract/system-prompt.js'
import type { RpcHandler } from '../../../links/router.js'
import { realOs } from '../../../os/real.js'
import { opaquePage } from '../opaque-page.js'
import { LinkedReportPages } from './linked-reports.js'
import { ReportPreviews } from './report-previews.js'
import { Reports, type ReportsDeps } from './reports.js'

export type ReportsWiring = Omit<ReportsDeps, 'os' | 'root' | 'previews' | 'page' | 'linked'> & { dataRoot: string; call: RpcHandler }

export function wireReports({ dataRoot, call, ...deps }: ReportsWiring): Reports {
  const os = realOs()
  const previews = new ReportPreviews(os, os.paths.path.join(dataRoot, 'report-previews'))
  return new Reports({ ...deps, os, root: REPORTS_FOLDER, previews, page: opaquePage, linked: new LinkedReportPages(call, () => os.clock.now()) })
}
