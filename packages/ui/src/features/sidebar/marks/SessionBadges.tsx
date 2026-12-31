import type { SessionSummary } from '@cc/core'
import { ReplacingMark } from '../../session/ReplacingMark.jsx'
import { StarMark } from './StarMark.jsx'

export function SessionBadges({ s }: { s: SessionSummary }) {
  return (
    <>
      {s.starred && <StarMark testId={`star-mark-${s.id}`} />}
      <ReplacingMark sessionId={s.id} />
      {s.merged && (
        <span
          className="shrink-0 rounded-md border border-line px-1 text-2xs leading-body text-ink-faint"
          data-testid={`merged-badge-${s.id}`}
          title="Branch merged into the trunk — safe to clean up from the delete dialog"
        >
          merged
        </span>
      )}
      {s.pr && !s.merged && (
        <span
          className="shrink-0 rounded-md border border-line px-1 text-2xs leading-body text-ink-faint"
          data-testid={`pr-badge-${s.id}`}
          title={`Pull request #${s.pr.number} — ${s.pr.state}\n${s.pr.url}`}
        >
          #{s.pr.number}
          {s.pr.state === 'closed' ? ' ✕' : ''}
        </span>
      )}
    </>
  )
}
