import type { ReportEntry } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { RelativeAge } from '../../components/RelativeAge.jsx'
import { Surface } from '../../components/Surface.jsx'
import { useMachineName } from '../../store/selectors.js'
import { useStore } from '../../store/store.js'
import { useReportPreview } from './previews.js'
import { ReportMenu } from './ReportMenu.jsx'

export function ReportCard({ report, onOpen, leaving = false }: { report: ReportEntry; onOpen: () => void; leaving?: boolean }) {
  const platform = usePlatform()
  const preview = useReportPreview(platform, report)
  const project = useStore((s) => (report.projectId ? (s.projects[report.projectId]?.name ?? null) : null))
  const machine = useMachineName(report.machine)
  return (
    <div
      className={`group relative min-w-0 transition-opacity duration-150 ${leaving ? 'pointer-events-none opacity-0' : 'cc-fade'}`}
      data-testid="report-card"
      data-report={report.id}
    >
      <Surface
        as="button"
        type="button"
        onClick={onOpen}
        title={report.title}
        className="flex w-full flex-col overflow-hidden text-left transition-colors duration-150 hover:border-line-strong focus-visible:border-line-strong"
      >
        <span className="relative block aspect-[16/10] w-full overflow-hidden border-b border-line bg-surface-deck">
          {preview ? (
            <img
              src={preview}
              alt=""
              className="cc-fade absolute inset-0 size-full object-cover object-top opacity-85 transition-opacity duration-150 group-hover:opacity-100"
              data-testid="report-preview"
            />
          ) : (
            <span className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-ink-faint" aria-hidden data-testid="report-poster">
              <span className="line-clamp-3">{report.title}</span>
            </span>
          )}
        </span>
        <span className="flex min-w-0 flex-col gap-0.5 px-2.5 py-2">
          <span className="line-clamp-2 text-sm font-medium text-ink">{report.title}</span>
          <span className="truncate text-xs text-ink-faint">
            {machine && <span data-testid="report-machine">{`${machine} · `}</span>}
            {project && `${project} · `}
            <RelativeAge when={report.modifiedAt} />
          </span>
        </span>
      </Surface>
      <ReportMenu
        report={report}
        onHover
        className="absolute right-1.5 top-1.5 rounded-md bg-surface-raised"
      />
    </div>
  )
}
