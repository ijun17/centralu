import type { KeyboardEventHandler, ReactNode } from 'react'
import { Button } from './Button.jsx'
import { Modal } from './Modal.jsx'

type DialogPanelProps = {
  title: ReactNode
  action: ReactNode
  error?: ReactNode
  errorTestId?: string
  onClose: () => void
  onSubmit?: () => void
  onKeyDown?: KeyboardEventHandler<HTMLFormElement>
  children: ReactNode
}

export function Dialog({ align, testId, ...panel }: DialogPanelProps & { align?: 'center' | 'top'; testId: string }) {
  return (
    <Modal onClose={panel.onClose} testId={testId} align={align}>
      <DialogPanel {...panel} />
    </Modal>
  )
}

export function DialogPanel({ title, action, error, errorTestId, onClose, onSubmit, onKeyDown, children }: DialogPanelProps) {
  return (
    <form
      className="cc-fade flex max-h-[calc(82vh/var(--text-zoom))] w-[440px] max-w-[calc(92vw/var(--text-zoom))] flex-col rounded-lg border border-line bg-surface-side p-4 shadow-(--shadow-modal)"
      onKeyDown={onKeyDown}
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit?.()
      }}
    >
      <h2 className="shrink-0 text-md font-medium text-ink">{title}</h2>
      <div className="-mx-4 mt-1.5 min-h-0 space-y-2.5 overflow-y-auto px-4 py-0.5 text-xs leading-body text-ink-muted">
        {children}
        {error && (
          <p className="whitespace-pre-wrap break-words rounded-md border border-line bg-surface-raised px-2.5 py-2 text-ink" role="alert" data-testid={errorTestId}>
            {error}
          </p>
        )}
      </div>
      <div className="mt-4 flex shrink-0 justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        {action}
      </div>
    </form>
  )
}
