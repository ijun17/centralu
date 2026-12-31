import { z } from 'zod'
import { REPORT_PREVIEW, ReportId } from '../../entities/reports.js'

export const reportsParams = {
  'reports.list': z.object({ unreached: z.literal(true).optional() }),
  'reports.resolve': z.object({ sessionId: z.string(), path: z.string() }),
  'reports.frame': z.object({ id: ReportId, hostOrigin: z.string(), capture: z.boolean().optional(), machine: z.string().optional(), modifiedAt: z.number().optional(), mode: z.enum(['dark', 'light']).optional(), print: z.boolean().optional() }),
  'reports.document': z.object({ id: ReportId, machine: z.string().optional() }),
  'reports.folder': z.object({ id: ReportId }),
  'reports.preview': z.object({ id: ReportId, machine: z.string().optional() }),
  'reports.savePreview': z.object({ id: ReportId, machine: z.string().optional(), modifiedAt: z.number(), png: z.string().max(Math.ceil((REPORT_PREVIEW.maxBytes * 4) / 3) + 4) }),
}
