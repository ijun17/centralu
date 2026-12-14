import { z } from 'zod'
import { ReportEntry } from '../../entities/reports.js'

export const reportsResults = {
  'reports.list': z.array(ReportEntry),
  'reports.resolve': ReportEntry.nullable(),
  'reports.frame': z.object({
    url: z.string().nullable().default(null),
    refused: z.enum(['gone', 'too_large']).nullable().default(null),
  }),
  'reports.folder': z.object({ path: z.string() }),
  'reports.preview': z.object({ png: z.string().nullable().default(null) }),
  'reports.savePreview': z.object({ saved: z.boolean() }),
}
