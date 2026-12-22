import { ReportIcon } from '../../components/icons.jsx'
import { useStore } from '../../store/store.js'
import { sidebarTileClass } from './GridButton.jsx'

export function ReportButton() {
  const active = useStore((s) => s.view === 'report')
  return (
    <button
      className={sidebarTileClass(active)}
      onClick={() => useStore.getState().openReport(null)}
      aria-pressed={active}
      data-testid="report-button"
      title="See the HTML reports agents made."
    >
      <ReportIcon size={13} />
      <span className="truncate font-medium tracking-tight">Report</span>
    </button>
  )
}
