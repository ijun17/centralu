import { z } from 'zod'
import { mergedList } from '../../machines.js'
import { ReportEntry } from '../../entities/reports.js'

const ReportRefusal = z.enum(['gone', 'too_large']).nullable().default(null)

export const reportsResults = {
  'reports.list': mergedList(ReportEntry),
  'reports.resolve': ReportEntry.nullable(),
  'reports.frame': z.object({
    url: z.string().nullable().default(null),
    refused: ReportRefusal,
    prints: z.boolean().optional(),
  }),
  'reports.document': z.object({
    html: z.string().nullable().default(null),
    refused: ReportRefusal,
  }),
  'reports.folder': z.object({ path: z.string() }),
  'reports.preview': z.object({ png: z.string().nullable().default(null) }),
  'reports.savePreview': z.object({ saved: z.boolean() }),
}
