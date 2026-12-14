import { useStore } from '../../store/store.js'
import { sidebarTileClass } from './GridButton.jsx'

export function ReportButton() {
  const active = useStore((s) => s.view === 'report')
  return (
    <div className="px-2 pb-1">
      <button
        className={sidebarTileClass(active)}
        onClick={() => useStore.getState().openReport(null)}
        aria-pressed={active}
        data-testid="report-button"
        title="See the HTML reports agents made."
      >
        <svg width={13} height={13} viewBox="0 0 16 16" fill="none" aria-hidden className="shrink-0">
          <rect x="2.5" y="1.5" width="11" height="13" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
          <path d="M5.5 11V8.5M8 11V5.5M10.5 11V7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
        <span className="truncate font-medium tracking-tight">Report</span>
      </button>
    </div>
  )
}
