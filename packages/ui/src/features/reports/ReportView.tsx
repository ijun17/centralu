import { useEffect, useRef, useState } from 'react'
import { reportKey, type ReportEntry } from '@cc/protocol/client'
import { DragRegion } from '../../components/DragRegion.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'
import { LEAVE_MS } from '../../components/presence.js'
import { useStore } from '../../store/store.js'
import { PreviewCapture } from './PreviewCapture.jsx'
import { ReportCard } from './ReportCard.jsx'
import { ReportFull } from './ReportFull.jsx'

const newestFirst = (a: ReportEntry, b: ReportEntry) => b.modifiedAt - a.modifiedAt || reportKey(a).localeCompare(reportKey(b))

export function withLeaving(now: readonly ReportEntry[], gone: readonly ReportEntry[]): { report: ReportEntry; leaving: boolean }[] {
  const listed = new Set(now.map(reportKey))
  return [...now.map((report) => ({ report, leaving: false })), ...gone.filter((r) => !listed.has(reportKey(r))).map((report) => ({ report, leaving: true }))].sort((a, b) =>
    newestFirst(a.report, b.report),
  )
}

function useLeaving(reports: readonly ReportEntry[]): { report: ReportEntry; leaving: boolean }[] {
  const [gone, setGone] = useState<ReportEntry[]>([])
  const before = useRef(reports)
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const listed = new Set(reports.map(reportKey))
    const left = before.current.filter((r) => !listed.has(reportKey(r)))
    before.current = reports
    if (left.length === 0) return
    setGone((g) => [...g, ...left])
    const timer = setTimeout(() => {
      timers.current.delete(timer)
      setGone((g) => g.filter((r) => !left.includes(r)))
    }, LEAVE_MS)
    timers.current.add(timer)
  }, [reports])
  useEffect(() => {
    const held = timers.current
    return () => held.forEach(clearTimeout)
  }, [])
  return withLeaving(reports, gone)
}

export function ReportView() {
  const reports = useStore((s) => s.reports)
  const openId = useStore((s) => s.openReportId)
  const trouble = useStore((s) => s.reportsTrouble)
  const open = openId ? reports?.find((r) => reportKey(r) === openId) : undefined
  if (open) return <ReportFull key={reportKey(open)} report={open} />
  return <ReportGrid reports={reports} trouble={trouble} />
}

function ReportGrid({ reports, trouble }: { reports: readonly ReportEntry[] | null; trouble: string | null }) {
  const shown = useLeaving(reports ?? [])
  return (
    <section className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface-floor" data-testid="report-view">
      <DragRegion className="flex min-h-10 shrink-0 items-center border-b border-line px-4 py-2">
        <h1 className="truncate text-md font-medium text-ink" data-testid="report-view-name">
          Report
        </h1>
      </DragRegion>
      <div className="relative min-h-0 flex-1 overflow-y-auto bg-surface-deck p-4">
        {reports === null ? (
          trouble && <EmptyState form="pane" className="h-full" title={trouble} testId="report-trouble" />
        ) : shown.length === 0 ? (
          <EmptyState form="pane" className="cc-fade h-full" title="No reports yet" hint="When an agent makes an HTML report, it shows up here" testId="report-empty" />
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-4" data-testid="report-grid">
            {shown.map(({ report, leaving }) => (
              <ReportCard key={reportKey(report)} report={report} leaving={leaving} onOpen={() => useStore.getState().openReport(reportKey(report))} />
            ))}
          </div>
        )}
      </div>
      <PreviewCapture />
    </section>
  )
}
