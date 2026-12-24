import { REPORTS_FOLDER } from '../adapters/contract/system-prompt.js'
import { realOs } from '../os/real.js'
import { LinkedReportPages } from './linked-reports.js'
import { ReportPreviews } from './report-previews.js'
import { Reports } from './reports.js'
import type { ReportsModuleDeps } from './port.js'

export type { Reports, ReportsModuleDeps } from './port.js'
export { DECLARATIONS } from './rpc.js'

export function wire(deps: ReportsModuleDeps): Reports {
  const { dataRoot, call, ...rest } = deps
  const os = realOs()
  const previews = new ReportPreviews(os, os.paths.path.join(dataRoot, 'report-previews'))
  return new Reports({ ...rest, os, root: REPORTS_FOLDER, previews, linked: new LinkedReportPages(call, () => os.clock.now()) })
}
