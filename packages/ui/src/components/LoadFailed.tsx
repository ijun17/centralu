import { useRef } from 'react'
import { Fold } from './Fold.jsx'

export function LoadFailed({
  what,
  error,
  onRetry,
  className = '',
  testId,
}: {
  what: string
  error: string
  onRetry?: () => void
  className?: string
  testId?: string
}) {
  return (
    <p className={`text-xs leading-body text-danger ${className}`} role="alert" data-testid={testId}>
      Could not read {what}: {error}
      {onRetry && (
        <>
          {' '}
          <button
            type="button"
            className="text-ink-faint underline-offset-2 hover:text-ink hover:underline"
            onClick={onRetry}
            data-testid={testId && `${testId}-retry`}
          >
            Retry
          </button>
        </>
      )}
    </p>
  )
}

export function LoadFailedFold({ error, ...rest }: { what: string; error: string | null; onRetry?: () => void; className?: string; testId?: string }) {
  const last = useRef('')
  if (error !== null) last.current = error
  return (
    <Fold open={error !== null}>
      <LoadFailed {...rest} error={last.current} />
    </Fold>
  )
}
