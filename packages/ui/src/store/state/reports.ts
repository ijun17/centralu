import type { ReportEntry } from '@cc/protocol/client'

export type ReportsSlice = {
  reports: ReportEntry[] | null
  reportsAsked: boolean
  reportsTrouble: string | null
  openReportId: string | null
  handedReport: ReportEntry | null
  refreshReports(): Promise<void>
  openReport(id: string | null, handed?: ReportEntry): void
  removeReport(id: string): Promise<string | null>
  openReportInBrowser(id: string): Promise<void>
}
