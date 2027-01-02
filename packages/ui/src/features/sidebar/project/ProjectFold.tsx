import { IconButton } from '../../../components/IconButton.jsx'
import { ChevronIcon } from '../../../components/icons.jsx'
import { DISCLOSURE_BUTTON, DISCLOSURE_ICON } from '../layout.js'

export function ProjectFold({ name, folded, onToggle }: { name: string; folded: boolean; onToggle: () => void }) {
  return (
    <IconButton
      label={folded ? `Expand ${name}` : `Collapse ${name}`}
      onClick={onToggle}
      testId={`project-fold-${name}`}
      className={DISCLOSURE_BUTTON}
      anchor={{ as: 'project-fold', 'data-fold-trigger': '', className: '-mr-1.5 ml-0.5 shrink-0' }}
    >
      <ChevronIcon open={!folded} size={DISCLOSURE_ICON} />
    </IconButton>
  )
}
