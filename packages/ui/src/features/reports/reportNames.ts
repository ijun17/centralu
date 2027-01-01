import { linkedReportName } from '@cc/protocol/client'

function asPath(written: string): string {
  try {
    return /^file:/i.test(written) ? decodeURIComponent(written) : written
  } catch {
    return written
  }
}

export const reportNameOf = (written: string): string => linkedReportName(asPath(written)) ?? written

export function reportsNamed(written: readonly string[]): string[] {
  return [...new Set(written.map(reportNameOf))]
}
