import { takesDone, type InboxItem } from '@cc/core'
import { CONTINUE_WORDS, turnStop } from '@cc/protocol/client'
import { Button, type ButtonProps } from '../../components/Button.js'
import { useStore } from '../../store/store.js'

export const opensAs = (it: InboxItem): string => (it.arrival ? 'Open mini app' : it.proposal ? 'Review' : 'Open session')

export function ContinueButton({ it, at, ...look }: { it: InboxItem; at: 'inbox' | 'pane' } & Pick<ButtonProps, 'shape' | 'size'>) {
  const stop = turnStop(it)
  if (stop === null || stop.kind === 'error') return null
  return (
    <Button
      {...look}
      onClick={() => void useStore.getState().send(it.id, CONTINUE_WORDS)}
      aria-label={`Continue: ${it.name}`}
      title={`Sends "${CONTINUE_WORDS}"`}
      data-testid={`${at}-continue-${it.id}`}
    >
      {stop.kind === 'wait' ? 'Continue now' : 'Continue'}
    </Button>
  )
}

export function RowActions({ it, onOpen, className }: { it: InboxItem; onOpen: () => void; className: string }) {
  const open = opensAs(it)
  return (
    <div className={`flex flex-wrap gap-1.5 ${className}`}>
      <ContinueButton it={it} at="inbox" shape="pill" />
      <Button shape="pill" onClick={onOpen} aria-label={`${open}: ${it.name}`} data-testid={`inbox-open-${it.id}`}>
        {open}
      </Button>
      {takesDone(it) && (
        <Button shape="pill" onClick={() => void useStore.getState().markDone(it.id)} aria-label={`Done: ${it.name}`} data-testid={`inbox-done-${it.id}`}>
          Done
        </Button>
      )}
    </div>
  )
}
