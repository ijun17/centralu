import { StarIcon } from '../../../components/icons.jsx'

/**
 * The person's star on a session row (#2633, docs/design-system.md §1, "A star is a faint mark after the name"): the row stays on
 * top of its project and out of the archive. Faint: it asks nothing of the person.
 */
export function StarMark({ testId }: { testId: string }) {
  return (
    <span className="shrink-0 text-ink-faint" aria-label="Starred" title="Starred: kept on top and out of the archive" data-testid={testId}>
      <StarIcon />
    </span>
  )
}
