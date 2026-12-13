const BAR = 'animate-pulse rounded-md bg-surface-hover/50'

export function SkeletonLines({
  lines = 3,
  className = '',
  label = 'Loading',
  testId,
}: {
  lines?: number
  className?: string
  label?: string
  testId?: string
}) {
  return (
    <div
      className={`cc-skeleton flex flex-col gap-2 ${className}`}
      role="status"
      aria-label={label}
      data-testid={testId}
    >
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className={`h-2.5 ${BAR}`} style={{ width: `${WIDTHS[i % WIDTHS.length]}%` }} />
      ))}
    </div>
  )
}

const WIDTHS = [72, 88, 56, 80, 64]

export function ChatSkeleton({
  testId = 'chat-skeleton',
  late = false,
}: {
  testId?: string
  late?: boolean
}) {
  return (
    <div
      className={`cc-skeleton ${late ? 'cc-skeleton-late' : ''} flex flex-col`}
      role="status"
      aria-label="Loading the conversation"
      data-testid={testId}
    >
      {[0, 1].map((turn) => (
        <div key={turn} className="flex flex-col">
          <div className="flex justify-end pb-4 pt-6">
            <div
              className="h-10 animate-pulse rounded-bubble bg-surface-hover/50"
              style={{ width: turn === 0 ? '38%' : '26%' }}
            />
          </div>
          <div className="mb-3 flex flex-col gap-2 rounded-bubble border border-line bg-surface-raised px-4 py-3.5">
            {(turn === 0 ? [92, 84, 96, 48] : [88, 70]).map((w, i) => (
              <div key={i} className={`h-3 ${BAR}`} style={{ width: `${w}%` }} />
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
