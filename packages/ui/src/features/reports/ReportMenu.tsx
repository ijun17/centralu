import { useRef, useState } from 'react'
import type { ReportEntry } from '@cc/protocol/client'
import { IconButton } from '../../components/IconButton.jsx'
import { DotsIcon } from '../../components/icons.jsx'
import { Menu, MenuDivider, MenuItem, thenClose } from '../../components/Menu.jsx'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useCopied } from '../../app/useCopied.js'
import { useStore } from '../../store/store.js'
import { DeleteReportDialog } from './DeleteReportDialog.jsx'
import { saveReportPdf } from './savePdf.js'

export function ReportMenu({ report, onHover = false, className = '' }: { report: ReportEntry; onHover?: boolean; className?: string }) {
  const platform = usePlatform()
  const [open, setOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const { copied, copy } = useCopied()
  const sessionShown = useStore((s) => !!report.sessionId && !!s.sessions[report.sessionId])
  const close = () => setOpen(false)
  const then = thenClose(close)
  return (
    <span className={`transition-opacity duration-150 ${onHover && !open ? 'opacity-0 focus-within:opacity-100 group-hover:opacity-100' : ''} ${className}`}>
      <IconButton ref={trigger} label="More" onClick={() => setOpen((v) => !v)} haspopup="menu" expanded={open} align="right" testId="report-menu">
        <DotsIcon />
      </IconButton>
      <Menu open={open} onClose={close} anchor={trigger.current} trigger={trigger.current} align="right" testId="report-menu-items">
        {!report.machine && (
          <MenuItem label="Open in browser" testId="report-open-browser" onClick={then(() => void useStore.getState().openReportInBrowser(report.id))} />
        )}
        <MenuItem label="Save as PDF…" testId="report-save-pdf" onClick={then(() => void saveReportPdf(platform, report))} />
        <MenuItem label={copied ? 'Copied' : 'Copy folder path'} testId="report-copy-path" onClick={() => copy(report.path)} />
        {sessionShown && report.sessionId && (
          <MenuItem label="Go to the session" testId="report-go-session" onClick={then(() => useStore.getState().focusSession(report.sessionId))} />
        )}
        {!report.machine && (
          <>
            <MenuDivider />
            <MenuItem label="Delete…" danger testId="report-delete-open" onClick={then(() => setDeleting(true))} />
          </>
        )}
      </Menu>
      {deleting && <DeleteReportDialog report={report} onClose={() => setDeleting(false)} />}
    </span>
  )
}
