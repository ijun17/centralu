import { IconButton } from '../../../components/IconButton.jsx'
import { ChevronIcon } from '../../../components/icons.jsx'
import { GUTTER_WIDTH, DISCLOSURE_BUTTON, DISCLOSURE_ICON } from '../layout.js'

export function ProjectFold({ name, folded, onToggle }: { name: string; folded: boolean; onToggle: () => void }) {
  return (
    <span data-fold-trigger className={`-mr-2 flex ${GUTTER_WIDTH} shrink-0 justify-center`}>
      <IconButton label={folded ? `Expand ${name}` : `Collapse ${name}`} onClick={onToggle} testId={`project-fold-${name}`} className={DISCLOSURE_BUTTON}>
        <ChevronIcon open={!folded} size={DISCLOSURE_ICON} />
      </IconButton>
    </span>
  )
}
