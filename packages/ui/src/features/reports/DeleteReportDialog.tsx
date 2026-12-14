import { useState } from 'react'
import type { ReportEntry } from '@cc/protocol/client'
import { Modal } from '../../components/Modal.jsx'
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
    <Modal onClose={onClose} testId="report-delete">
      <div className="w-[380px] max-w-[calc(90vw/var(--text-zoom))] rounded-lg border border-line bg-surface-side p-4 shadow-(--shadow-modal)">
        <p className="text-md text-ink">Delete this report?</p>
        <p className="mt-1.5 truncate text-sm text-ink-muted">{report.title}</p>
        <p className="mt-2 text-xs leading-body text-ink-faint">Its folder moves to the Trash.</p>
        {failed && (
          <div className="cc-expand mt-2 grid">
            <p role="alert" className="min-h-0 overflow-hidden rounded-md border border-danger bg-danger-bg px-2 py-1.5 text-xs leading-body text-ink" data-testid="report-delete-failed">
              Could not move the report to the Trash
              <span className="mt-0.5 block break-words text-ink-muted">{failed}</span>
            </p>
          </div>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <button className="rounded-md px-2 py-1 text-sm text-ink-faint hover:text-ink" onClick={onClose}>
            Cancel
          </button>
          <Button variant="danger" onClick={() => void remove()} busy={busy} busyText="Deleting…" data-testid="report-delete-yes">
            Delete
          </Button>
        </div>
      </div>
    </Modal>
  )
}
