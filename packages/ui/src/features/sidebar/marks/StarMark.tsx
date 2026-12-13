import { StarIcon } from '../../../components/icons.jsx'

export function StarMark({ testId }: { testId: string }) {
  return (
    <span className="shrink-0 text-ink-faint" aria-label="Starred" title="Starred: kept on top and out of the archive" data-testid={testId}>
      <StarIcon />
    </span>
  )
}
