import { useState } from 'react'
import type { ReportEntry } from '@cc/protocol/client'
import { Dialog } from '../../components/Dialog.jsx'
import { Button } from '../../components/Button.jsx'
import { useStore } from '../../store/store.js'

export function DeleteReportDialog({ report, onClose }: { report: ReportEntry; onClose: () => void }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const remove = async () => {
    setBusy(true)
    setFailed(null)
    const reason = await useStore.getState().removeReport(report.id)
    setBusy(false)
    if (reason === null) onClose()
    else setFailed(reason)
  }
  return (
    <Dialog
      title="Delete this report?"
      onClose={onClose}
      error={
        failed && (
          <>
            Could not move the report to the Trash
            <span className="mt-0.5 block text-ink-muted">{failed}</span>
          </>
        )
      }
      errorTestId="report-delete-failed"
      action={
        <Button variant="danger" onClick={() => void remove()} busy={busy} busyText="Deleting…" data-testid="report-delete-yes">
          Delete
        </Button>
      }
      testId="report-delete"
    >
      <p className="truncate text-sm">{report.title}</p>
      <p>Its folder moves to the Trash.</p>
    </Dialog>
  )
}
