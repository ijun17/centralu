import { Tooltip } from '../../../components/primitives.jsx'
import { ChevronIcon } from '../../../components/icons.jsx'
import { DISCLOSURE_BUTTON, DISCLOSURE_ICON, END_COLUMN } from '../layout.js'

export function GroupToggle({ as, folded, label, testId, onToggle }: { as?: 'span' | 'session-fold'; folded: boolean; label: string; testId: string; onToggle: () => void }) {
  return (
    <Tooltip as={as} content={label} testId={`${testId}-tip`} className={END_COLUMN}>
      <button
        type="button"
        aria-label={label}
        aria-expanded={!folded}
        onClick={onToggle}
        data-testid={testId}
        className={`-mx-px flex ${DISCLOSURE_BUTTON} shrink-0 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-surface-hover/60 hover:text-ink`}
      >
        <ChevronIcon open={!folded} size={DISCLOSURE_ICON} />
      </button>
    </Tooltip>
  )
}
