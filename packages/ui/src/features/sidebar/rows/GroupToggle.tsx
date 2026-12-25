import { Tooltip } from '../../../components/primitives.jsx'
import { ChevronIcon } from '../../../components/icons.jsx'
import { GUTTER_WIDTH, DISCLOSURE_BUTTON, DISCLOSURE_ICON } from '../layout.js'

export function GroupToggle({ folded, label, testId, onToggle }: { folded: boolean; label: string; testId: string; onToggle: () => void }) {
  return (
    <span className={`absolute inset-y-0 left-(--row-indent) flex -translate-x-full ${GUTTER_WIDTH} items-center justify-center`}>
      <Tooltip content={label} testId={`${testId}-tip`}>
        <button
          type="button"
          aria-label={label}
          aria-expanded={!folded}
          onClick={onToggle}
          data-testid={testId}
          className={`flex ${DISCLOSURE_BUTTON} items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-surface-hover/60 hover:text-ink`}
        >
          <ChevronIcon open={!folded} size={DISCLOSURE_ICON} />
        </button>
      </Tooltip>
    </span>
  )
}
