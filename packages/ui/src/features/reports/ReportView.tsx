import { useEffect, useRef, useState } from 'react'
import { reportKey, type ReportEntry } from '@cc/protocol/client'
import { isPlainEscape } from '../../app/keys.js'
import { DragRegion } from '../../components/DragRegion.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'
import { LEAVE_MS } from '../../components/presence.js'
import { TextInput } from '../../components/TextField.jsx'
import { reportOpen } from '../../store/navigation.js'
import { useStore } from '../../store/store.js'
import { PreviewCapture } from './PreviewCapture.jsx'
import { projectNameOf, ReportCard } from './ReportCard.jsx'
import { ReportFull } from './ReportFull.jsx'

const newestFirst = (a: ReportEntry, b: ReportEntry) => b.modifiedAt - a.modifiedAt || reportKey(a).localeCompare(reportKey(b))

export function withLeaving(now: readonly ReportEntry[], gone: readonly ReportEntry[]): { report: ReportEntry; leaving: boolean }[] {
  const listed = new Set(now.map(reportKey))
  return [...now.map((report) => ({ report, leaving: false })), ...gone.filter((r) => !listed.has(reportKey(r))).map((report) => ({ report, leaving: true }))].sort((a, b) =>
    newestFirst(a.report, b.report),
  )
}

const FINALS_FROM_11A8 = 'ㄱ ㄲ ㄱㅅ ㄴ ㄴㅈ ㄴㅎ ㄷ ㄹ ㄹㄱ ㄹㅁ ㄹㅂ ㄹㅅ ㄹㅌ ㄹㅍ ㄹㅎ ㅁ ㅂ ㅂㅅ ㅅ ㅆ ㅇ ㅈ ㅊ ㅋ ㅌ ㅍ ㅎ'.split(' ')
const VOWELS_FROM_116A = 'ㅗㅏ ㅗㅐ ㅗㅣ ㅛ ㅜ ㅜㅓ ㅜㅔ ㅜㅣ ㅠ ㅡ ㅡㅣ'.split(' ')
const lettersAsTyped = (words: string) =>
  words
    .normalize('NFKD')
    .replace(/[\u11a8-\u11c2]/g, (c) => FINALS_FROM_11A8[c.charCodeAt(0) - 0x11a8] ?? c)
    .replace(/[\u116a-\u1174]/g, (c) => VOWELS_FROM_116A[c.charCodeAt(0) - 0x116a] ?? c)
    .normalize('NFKD')

export function matchesSearch(title: string, project: string | null, typed: string): boolean {
  const names = lettersAsTyped(`${title} ${project ?? ''}`.toLowerCase())
  return lettersAsTyped(typed.toLowerCase())
    .split(/\s+/)
    .every((word) => names.includes(word))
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
  const trouble = useStore((s) => s.reportsTrouble)
  const [typed, setTyped] = useState('')
  const open = useStore(reportOpen)
  if (open) return <ReportFull key={reportKey(open)} report={open} />
  return <ReportGrid reports={reports} trouble={trouble} typed={typed} onType={setTyped} />
}

function ReportGrid({
  reports,
  trouble,
  typed,
  onType,
}: {
  reports: readonly ReportEntry[] | null
  trouble: string | null
  typed: string
  onType: (typed: string) => void
}) {
  const projects = useStore((s) => s.projects)
  const all = useLeaving(reports ?? [])
  const found = all.filter(({ report }) => matchesSearch(report.title, projectNameOf({ projects }, report), typed))
  return (
    <report-view className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface-floor" data-testid="report-view">
      <DragRegion className="flex h-header shrink-0 items-center gap-3 border-b border-line px-4">
        <h1 className="shrink-0 text-md font-medium text-ink" data-testid="report-view-name">
          Report
        </h1>
        {all.length > 0 && (
          <TextInput
            size="xs"
            className="ml-auto w-56 min-w-0"
            placeholder="Search by name or project"
            aria-label="Search reports by name or project"
            value={typed}
            onChange={(e) => onType(e.target.value)}
            onKeyDown={(e) => {
              if (!typed || !isPlainEscape(e.nativeEvent)) return
              e.preventDefault()
              onType('')
            }}
            data-testid="report-search"
          />
        )}
      </DragRegion>
      <div className="relative min-h-0 flex-1 overflow-y-auto bg-surface-deck p-4">
        {reports === null ? (
          trouble && <EmptyState form="pane" className="h-full" title={trouble} testId="report-trouble" />
        ) : all.length === 0 ? (
          <EmptyState form="pane" className="cc-fade h-full" title="No reports yet" hint="When an agent makes an HTML report, it shows up here" testId="report-empty" />
        ) : found.length === 0 ? (
          <EmptyState form="pane" className="cc-fade h-full" title="No results" hint="Search looks at the names of reports and their projects" testId="report-no-results" />
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-4" data-testid="report-grid">
            {found.map(({ report, leaving }) => (
              <ReportCard key={reportKey(report)} report={report} project={projectNameOf({ projects }, report)} leaving={leaving} onOpen={() => useStore.getState().openReport(reportKey(report))} />
            ))}
          </div>
        )}
      </div>
      <PreviewCapture />
    </report-view>
  )
}
