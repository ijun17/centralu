import type { ReportEntry } from '@cc/protocol/client'

export type ReportsSlice = {
  reports: ReportEntry[] | null
  reportsAsked: boolean
  reportsTrouble: string | null
  openReportId: string | null
  refreshReports(): Promise<void>
  openReport(id: string | null): void
  removeReport(id: string): Promise<string | null>
  openReportInBrowser(id: string): Promise<void>
}
