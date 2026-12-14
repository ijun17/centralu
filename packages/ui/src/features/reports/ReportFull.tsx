import { useEffect, useRef, useState } from 'react'
import { errorMessage, type ReportEntry } from '@cc/protocol/client'
import type { ReportFrame } from '@cc/platform/ports'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { Button } from '../../components/Button.jsx'
import { DragRegion } from '../../components/DragRegion.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'
import { StepIcon } from '../../components/icons.jsx'
import { useStore } from '../../store/store.js'
import { REPORT_FRAME_SANDBOX } from './PreviewCapture.jsx'
import { reportPostOf } from './previews.js'
import { ReportMenu } from './ReportMenu.jsx'

const OPENABLE = /^(https?:|mailto:)/i

export function ReportFull({ report }: { report: ReportEntry }) {
  const platform = usePlatform()
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [frame, setFrame] = useState<ReportFrame | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [link, setLink] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setFrame(null)
    setFailed(null)
    platform.reports.frame(report.id, { hostOrigin: window.location.origin, machine: report.machine }).then(
      (f) => live && setFrame(f),
      (e: unknown) => live && setFailed(errorMessage(e)),
    )
    return () => {
      live = false
    }
  }, [platform, report.id, report.modifiedAt, report.machine])

  useEffect(() => {
    const heard = (e: MessageEvent) => {
      if (e.source !== frameRef.current?.contentWindow) return
      const post = reportPostOf(e.data)
      const href = post?.kind === 'link' && OPENABLE.test(post.href) ? post.href : null
      if (href) setLink((asked) => asked ?? href)
    }
    window.addEventListener('message', heard)
    return () => window.removeEventListener('message', heard)
  }, [])

  const openLink = (url: string) => {
    setLink(null)
    void platform.system.openUrl(url).catch((e: unknown) => useStore.setState({ toast: `Could not open the link: ${errorMessage(e)}` }))
  }

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface-floor" data-testid="report-full">
      <DragRegion className="flex min-h-10 shrink-0 items-center gap-2 border-b border-line px-2 py-1.5">
        <Button variant="quiet" size="sm" onClick={() => useStore.getState().openReport(null)} data-testid="report-back">
          <span className="flex items-center gap-1">
            <StepIcon dir={-1} size={12} />
            All reports
          </span>
        </Button>
        <h1 className="min-w-0 flex-1 truncate text-md font-medium text-ink" data-testid="report-title">
          {report.title}
        </h1>
        <ReportMenu report={report} />
      </DragRegion>
      {link && (
        <div className="cc-fade flex shrink-0 items-center gap-2 border-b border-line bg-surface-raised px-3 py-2 text-sm text-ink" data-testid="report-link-ask">
          <span className="min-w-0 flex-1 truncate">
            This report wants to open <span className="readout text-ink-muted">{link}</span>
          </span>
          <Button variant="secondary" data-testid="report-link-open" onClick={() => openLink(link)}>
            Open
          </Button>
          <button type="button" className="rounded-md px-2 py-0.5 text-ink-muted hover:bg-surface-hover" data-testid="report-link-cancel" onClick={() => setLink(null)}>
            Cancel
          </button>
        </div>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col bg-surface-deck">
        {failed ? (
          <EmptyState form="pane" className="flex-1 px-6" title="This report could not be shown" hint={failed} testId="report-failed" />
        ) : frame?.refused === 'gone' ? (
          <EmptyState form="pane" className="flex-1 px-6" title="This report is gone" hint="Its folder was moved or deleted." testId="report-gone" />
        ) : frame?.refused === 'too_large' ? (
          <EmptyState form="pane" className="flex-1 px-6" title="This report is too large to show here" testId="report-too-large">
            {!report.machine && (
              <Button className="mt-3" onClick={() => void useStore.getState().openReportInBrowser(report.id)}>
                Open in browser
              </Button>
            )}
          </EmptyState>
        ) : frame?.url ? (
          <iframe
            key={frame.url}
            ref={frameRef}
            src={frame.url}
            title={report.title}
            sandbox={REPORT_FRAME_SANDBOX}
            className="cc-fade min-h-0 w-full flex-1 border-0"
            data-testid="report-frame"
          />
        ) : null}
      </div>
    </section>
  )
}
