import type { InboxItem } from '@cc/core'
import { CONTINUE_WORDS, turnStop } from '@cc/protocol/client'
import { Button } from '../../components/Button.js'
import { useStore } from '../../store/store.js'
import { doneable } from './inboxList.js'

export function RowActions({ it, at, onOpen, className }: { it: InboxItem; at: 'inbox' | 'pane'; onOpen: () => void; className: string }) {
  const stop = turnStop(it)
  const goesOn = stop?.kind === 'wait' ? 'Continue now' : stop?.kind === 'stopped' ? 'Continue' : null
  const open = it.arrival ? 'Open app' : it.proposal ? 'Review' : 'Open session'
  return (
    <div className={`flex flex-wrap gap-1.5 ${className}`}>
      {goesOn && (
        <Button
          shape="pill"
          onClick={() => void useStore.getState().send(it.id, CONTINUE_WORDS)}
          aria-label={`Continue: ${it.name}`}
          title={`Sends "${CONTINUE_WORDS}"`}
          data-testid={`${at}-continue-${it.id}`}
        >
          {goesOn}
        </Button>
      )}
      <Button shape="pill" variant="quiet" onClick={onOpen} aria-label={`${open}: ${it.name}`} data-testid={`${at}-open-${it.id}`}>
        {open}
      </Button>
      {doneable(it) && (
        <Button shape="pill" variant="quiet" onClick={() => void useStore.getState().markDone(it.id)} aria-label={`Done: ${it.name}`} data-testid={`${at}-done-${it.id}`}>
          Done
        </Button>
      )}
    </div>
  )
}
