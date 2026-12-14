import { realOs } from '../../os/real.js'
import { opaquePage } from '../opaque-page.js'
import { reportsRoot } from './report-files.js'
import { ReportPreviews } from './report-previews.js'
import { Reports, type ReportsDeps } from './reports.js'

export type ReportsWiring = Omit<ReportsDeps, 'os' | 'root' | 'previews' | 'page'> & { dataRoot: string }

export function wireReports({ dataRoot, ...deps }: ReportsWiring): Reports {
  const os = realOs()
  const previews = new ReportPreviews(os, os.paths.path.join(dataRoot, 'report-previews'))
  return new Reports({ ...deps, os, root: reportsRoot(os), previews, page: opaquePage })
}
