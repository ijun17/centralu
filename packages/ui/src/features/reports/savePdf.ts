import { errorMessage, type ReportEntry } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import { useStore } from '../../store/store.js'
import { activeTheme } from '../miniapp-frame/hostStyles.js'

const REFUSED = { gone: 'its folder was moved or deleted', too_large: 'it is too large' }

export async function saveReportPdf(platform: Platform, { id, machine, modifiedAt }: ReportEntry): Promise<void> {
  const failed = (why: string) => useStore.setState({ toast: `Could not save this report as a PDF: ${why}` })
  try {
    const page = await platform.reports.frame({ id, hostOrigin: window.location.origin, machine, modifiedAt, mode: activeTheme(), print: true })
    if (page.url && !page.prints) useStore.setState({ toast: 'Update Centralu to save reports as PDF' })
    else if (page.url) await platform.system.openUrl(page.url)
    else failed(REFUSED[page.refused ?? 'gone'])
  } catch (e) {
    failed(errorMessage(e))
  }
}
