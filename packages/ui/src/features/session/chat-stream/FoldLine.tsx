import { Disclosure } from '../../../components/Disclosure.jsx'
import { foldSummary, type Fold } from './foldRuns.js'
import { TurnPlan, TurnState, type Turn } from './TurnState.jsx'

export function FoldLine({
  fold,
  open,
  live,
  plannedIn,
  turn,
  onToggle,
}: {
  fold: Fold
  open: boolean
  live: boolean
  plannedIn: string | null
  turn: Turn | null
  onToggle: () => void
}) {
  const summary = foldSummary(fold, live)
  return (
    <>
      {plannedIn && <TurnPlan sessionId={plannedIn} />}
      <tool-group className={turn ? 'grid grid-cols-[minmax(0,max-content)_minmax(min(7rem,50%),1fr)] items-center gap-x-2' : 'block'}>
        <Disclosure
          open={open}
          onToggle={onToggle}
          data-testid="fold-line"
          data-fold-open={open}
          data-fold-at={fold.first}
        >
          <span className="min-w-0 truncate" title={summary} data-testid="fold-summary">
            {summary}
          </span>
          {fold.failed > 0 && (
            <span className="shrink-0 whitespace-nowrap text-ink-muted" data-testid="fold-failed">
              {fold.failed} failed
            </span>
          )}
        </Disclosure>
        {turn && <TurnState {...turn} />}
      </tool-group>
    </>
  )
}
