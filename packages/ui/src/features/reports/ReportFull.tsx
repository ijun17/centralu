import { useEffect, useRef, useState } from 'react'
import { errorMessage, type ReportEntry, type RpcResult } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { Button } from '../../components/Button.jsx'
import { DragRegion } from '../../components/DragRegion.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'
import { IconButton } from '../../components/IconButton.jsx'
import { StepIcon } from '../../components/icons.jsx'
import { useStore } from '../../store/store.js'
import { REPORT_FRAME_SANDBOX } from './PreviewCapture.jsx'
import { reportPostOf } from './previews.js'
import { ReportMenu } from './ReportMenu.jsx'
import { useShownMode } from './useShownMode.js'
import { BoundedText } from '../../components/BoundedText.jsx'
import { InlineConfirm } from '../../components/InlineConfirm.jsx'

const OPENABLE = /^(https?:|mailto:)/i

const listAgain = () => void useStore.getState().refreshReports()

export function ReportFull({ report }: { report: ReportEntry }) {
  const platform = usePlatform()
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [frame, setFrame] = useState<RpcResult<'reports.frame'> | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [link, setLink] = useState<string | null>(null)
  const mode = useShownMode()

  useEffect(() => {
    let live = true
    setFrame(null)
    setFailed(null)
    platform.reports.frame({ id: report.id, hostOrigin: window.location.origin, machine: report.machine, modifiedAt: report.modifiedAt, mode }).then(
      (f) => {
        if (!live) return
        setFrame(f)
        if (!f.url) listAgain()
      },
      (e: unknown) => {
        if (!live) return
        setFailed(errorMessage(e))
        listAgain()
      },
    )
    return () => {
      live = false
    }
  }, [platform, report.id, report.modifiedAt, report.machine, mode])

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
    <report-page className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface-floor" data-testid="report-full">
      <DragRegion className="flex h-header shrink-0 items-center gap-2 border-b border-line px-2">
        <IconButton label="All reports" onClick={() => useStore.getState().openReport(null)} testId="report-back">
          <StepIcon dir={-1} />
        </IconButton>
        <h1 className="min-w-0 flex-1 truncate text-md font-medium text-ink" data-testid="report-title">
          {report.title}
        </h1>
        <ReportMenu report={report} className="flex" />
      </DragRegion>
      {link && (
        <div className="shrink-0 border-b border-line px-2 pb-2">
          <InlineConfirm
            text={
              <>
                This report wants to open <BoundedText text={link} className="max-h-24 font-mono text-ink-muted" />
              </>
            }
            yesLabel="Open"
            onYes={() => openLink(link)}
            onNo={() => setLink(null)}
            testId="report-link-ask"
            yesTestId="report-link-open"
            noTestId="report-link-cancel"
          />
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
            onLoad={listAgain}
            title={report.title}
            sandbox={REPORT_FRAME_SANDBOX}
            className="cc-fade min-h-0 w-full flex-1 border-0"
            data-testid="report-frame"
          />
        ) : null}
      </div>
    </report-page>
  )
}
