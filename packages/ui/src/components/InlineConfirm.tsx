import { useId, type ReactNode } from 'react'
import { Button } from './Button.jsx'

export function InlineConfirm({
  text,
  children,
  yesLabel,
  tone = 'neutral',
  busy = false,
  onYes,
  onNo,
  testId,
  yesTestId = testId && `${testId}-yes`,
  noTestId = testId && `${testId}-no`,
  textTestId,
}: {
  text: ReactNode
  children?: ReactNode
  yesLabel: string
  tone?: 'neutral' | 'danger'
  busy?: boolean
  onYes: () => void
  onNo: () => void
  testId?: string
  yesTestId?: string
  noTestId?: string
  textTestId?: string
}) {
  const question = useId()
  return (
    <div
      role="group"
      aria-labelledby={question}
      className={`cc-fade mt-2 rounded-md border px-2.5 py-2 ${tone === 'danger' ? 'border-danger bg-danger-bg' : 'border-line bg-surface-floor'}`}
      data-testid={testId}
    >
      <div id={question} className="text-xs leading-body text-ink" data-testid={textTestId}>
        {text}
      </div>
      {children}
      <div className="mt-2 flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onNo} data-testid={noTestId}>
          Cancel
        </Button>
        <Button variant={tone === 'danger' ? 'danger' : 'primary'} size="sm" disabled={busy} onClick={onYes} data-testid={yesTestId}>
          {yesLabel}
        </Button>
      </div>
    </div>
  )
}
