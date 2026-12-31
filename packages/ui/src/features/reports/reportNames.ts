import { linkedReportName } from '@cc/protocol/client'

export const reportNameOf = (written: string): string => linkedReportName(written) ?? written

export function reportsNamed(written: readonly string[]): string[] {
  return [...new Set(written.map(reportNameOf))]
}
