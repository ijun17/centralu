import { ReportIcon } from '../../components/icons.jsx'
import { useStore } from '../../store/store.js'
import { menuRow } from './layout.js'

export function ReportButton() {
  const active = useStore((s) => s.view === 'report')
  return (
    <report-button className="block" selected={active}>
      <button
        className={menuRow(active)}
        onClick={() => useStore.getState().openReport(null)}
        aria-pressed={active}
        data-testid="report-button"
        title="See the HTML reports agents made."
      >
        <ReportIcon size={13} />
        <span className="truncate">Report</span>
      </button>
    </report-button>
  )
}
