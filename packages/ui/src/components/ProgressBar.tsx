export function ProgressBar({ value, label, testId, className = '' }: { value: number | null; label: string; testId?: string; className?: string }) {
  const pct = value === null ? 100 : Math.max(0, Math.min(1, value)) * 100
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value === null ? undefined : Math.round(pct)}
      className={`h-1 overflow-hidden rounded-full bg-line ${className}`}
      data-testid={testId}
    >
      <div className={`cc-progress h-full rounded-full bg-ink-muted ${value === null ? 'breathe' : ''}`} style={{ width: `${pct}%` }} />
    </div>
  )
}
