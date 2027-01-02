import type { ReactNode } from 'react'
import { formatWhen } from '@cc/core'
import type { ReportEntry } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { Badge } from '../../components/Badge.jsx'
import { ReportIcon } from '../../components/icons.jsx'
import { RelativeAge } from '../../components/RelativeAge.jsx'
import { Surface } from '../../components/Surface.jsx'
import { useMachineName } from '../../store/selectors.js'
import { useStore, type AppState } from '../../store/store.js'
import { useReportPreview } from './previews.js'
import { ReportMenu } from './ReportMenu.jsx'

const CARD = 'w-full overflow-hidden text-left transition-colors duration-150 hover:border-line-strong focus-visible:border-line-strong'

function Preview({ src }: { src: string }) {
  return (
    <img
      src={src}
      alt=""
      className="cc-fade absolute inset-0 size-full object-cover object-top opacity-85 transition-opacity duration-150 group-hover:opacity-100"
      data-testid="report-preview"
    />
  )
}

export const projectNameOf = ({ projects }: Pick<AppState, 'projects'>, { projectId }: ReportEntry): string | null =>
  projectId ? (projects[projectId]?.name ?? null) : null

const factsOf = (report: ReportEntry, project: string | null) => ({ report: report.id, name: report.title, project: project ?? undefined, time: formatWhen(report.modifiedAt) })

function Origin({ report, project }: { report: ReportEntry; project: string | null }) {
  const machine = useMachineName(report.machine)
  return (
    <>
      {machine && <span data-testid="report-machine">{`${machine} · `}</span>}
      {project && `${project} · `}
      <RelativeAge when={report.modifiedAt} />
    </>
  )
}

function RowParts({ preview, title, origin }: { preview: string | null; title: string; origin: ReactNode }) {
  return (
    <>
      <span className="relative block aspect-[16/10] w-2/5 shrink-0 overflow-hidden border-r border-line bg-surface-deck">
        {preview ? (
          <Preview src={preview} />
        ) : (
          <span className="absolute inset-0 flex items-center justify-center text-ink-faint" data-testid="report-poster">
            <ReportIcon size={24} />
          </span>
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1 px-3 py-2.5">
        <Badge>Report</Badge>
        <span className="line-clamp-2 min-h-[2lh] text-md font-medium text-ink [overflow-wrap:anywhere]">{title}</span>
        <span className="mt-auto h-[1lh] truncate text-xs text-ink-faint">{origin}</span>
      </span>
    </>
  )
}

export function ReportRow({ report, onOpen }: { report: ReportEntry; onOpen: () => void }) {
  const preview = useReportPreview(usePlatform(), report)
  const project = useStore((s) => projectNameOf(s, report))
  return (
    <report-card {...factsOf(report, project)} className="group relative block min-w-0" data-testid="report-card">
      <Surface as="button" type="button" onClick={onOpen} title={report.title} className={`flex ${CARD}`}>
        <RowParts preview={preview} title={report.title} origin={<Origin report={report} project={project} />} />
      </Surface>
      <ReportMenu report={report} onHover className="absolute right-1.5 top-1.5 rounded-md bg-surface-raised" />
    </report-card>
  )
}

export function ReportRowLoading() {
  return (
    <Surface className="flex overflow-hidden" aria-hidden data-testid="report-loading">
      <RowParts preview={null} title="" origin={null} />
    </Surface>
  )
}

export function ReportCard({ report, project, onOpen, leaving = false }: { report: ReportEntry; project: string | null; onOpen: () => void; leaving?: boolean }) {
  const preview = useReportPreview(usePlatform(), report)
  return (
    <report-card
      {...factsOf(report, project)}
      className={`group relative block min-w-0 transition-opacity duration-150 ${leaving ? 'pointer-events-none opacity-0' : 'cc-fade'}`}
      data-testid="report-card"
    >
      <Surface
        as="button"
        type="button"
        onClick={onOpen}
        title={report.title}
        className={`flex flex-col ${CARD}`}
      >
        <span className="relative block aspect-[16/10] w-full overflow-hidden border-b border-line bg-surface-deck">
          {preview ? (
            <Preview src={preview} />
          ) : (
            <span className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-ink-faint" aria-hidden data-testid="report-poster">
              <span className="line-clamp-3">{report.title}</span>
            </span>
          )}
        </span>
        <span className="flex min-w-0 flex-col gap-0.5 px-2.5 py-2">
          <span className="line-clamp-2 min-h-[2lh] text-sm font-medium text-ink [overflow-wrap:anywhere]">{report.title}</span>
          <span className="truncate text-xs text-ink-faint">
            <Origin report={report} project={project} />
          </span>
        </span>
      </Surface>
      <ReportMenu
        report={report}
        onHover
        className="absolute right-1.5 top-1.5 rounded-md bg-surface-raised"
      />
    </report-card>
  )
}
