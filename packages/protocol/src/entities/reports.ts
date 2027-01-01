import { z } from 'zod'
import { APP_NAME } from '../brand.js'
import { windowsShortens } from '../paths.js'

export const REPORTS_HOME_PARTS = [APP_NAME, 'reports'] as const

export const REPORT_FILE = 'index.html'

const REPORT_NAME = /^\d{4}-\d{2}-\d{2}-[^\\/:*?"<>|]{1,120}$/

export function isReportName(name: string): boolean {
  return REPORT_NAME.test(name) && !windowsShortens(name) && [...name].every((c) => c.charCodeAt(0) >= 0x20)
}

export const ReportId = z.string().refine(isReportName, 'not a report folder name')

export const ReportEntry = z.object({
  id: ReportId,
  title: z.string(),
  modifiedAt: z.number(),
  path: z.string(),
  sessionId: z.string().nullable().default(null),
  projectId: z.string().nullable().default(null),
  machine: z.string().nullable().default(null),
})
export type ReportEntry = z.infer<typeof ReportEntry>

export function reportKey(r: Pick<ReportEntry, 'id' | 'machine'>): string {
  return r.machine ? `${r.machine}/${r.id}` : r.id
}

const LINKED_REPORT = /(?:^|[\\/])reports[\\/](\d{4}-\d{2}-\d{2}-[^\\/]+)[\\/]index\.html$/

export function linkedReportName(path: string): string | null {
  const name = LINKED_REPORT.exec(path)?.[1]
  return name !== undefined && isReportName(name) ? name : null
}

const PATH_STOP = /(?:[\s()<>"'`[\]]+|^)[*“‘「『（]*/

const REPORT_END = /index\.html(?![._-]?[A-Za-z0-9])/

const PATH_MAX_CHARS = 4096

export function writtenReports(text: string): string[] {
  const found = new Set<string>()
  for (const token of text.split(PATH_STOP)) {
    const at = token.length > PATH_MAX_CHARS ? -1 : token.search(REPORT_END)
    const written = token.slice(0, at + REPORT_FILE.length)
    if (at >= 0 && linkedReportName(written) !== null) found.add(written)
  }
  return [...found]
}

export const linksReport = (text: string, written: string): boolean => writtenReports(text).includes(written)

export const REPORT_PREVIEW ={ width: 640, height: 400, maxBytes: 1024 * 1024 } as const

export const REPORT_POST = 'centraluReport'

export type ReportPost = { kind: 'link'; href: string } | { kind: 'preview'; png: string | null }
