import { useCallback } from 'react'
import { waitsOnAnswer, type InboxItem } from '@cc/core'
import { CONTINUE_WORDS, inboxListing, turnStop, type Interruption, type SessionState } from '@cc/protocol/client'
import { useLabelNow } from '../../app/useLabelNow.js'
import { nextWaitingTick } from '../../app/labelClock.js'
import { Button } from '../../components/Button.js'
import { ListRow } from '../../components/ListRow.jsx'
import { StateDot, formatWaiting, waitingTone } from '../../components/primitives.jsx'
import { useStore } from '../../store/store.js'
import { appCanLines } from '../../store/uses-lines.js'
import { SessionMachineTag } from '../machines/MachineTag.jsx'
import { RowApproval } from '../approval/RowApproval.jsx'
import { ANSWER_WORDS, inboxStateLabel } from './inboxLabel.js'

export function InboxSessionRow({ it, project, active, settled, onOpen }: { it: InboxItem; project: string; active: boolean; settled: boolean; onOpen: () => void }) {
  const markDone = useStore((s) => s.markDone)
  const stop = turnStop(it)
  const state = it.arrival ? arrivalAsks(it.arrival.asks) : inboxStateLabel(it, stop)
  const approval = waitsOnAnswer(it)
  return (
    <ListRow
      active={active}
      onClick={onOpen}
      testId={`inbox-item-${it.id}`}
      trailing={
        <>
          {(stop?.kind === 'wait' || stop?.kind === 'stopped') && (
            <Button
              shape="pill"
              className="mr-1.5"
              onClick={() => void useStore.getState().send(it.id, CONTINUE_WORDS)}
              aria-label={`Continue: ${it.name}`}
              title={`Sends "${CONTINUE_WORDS}"`}
              data-testid={`inbox-continue-${it.id}`}
            >
              {stop.kind === 'wait' ? 'Continue now' : 'Continue'}
            </Button>
          )}
          {doneable(it) && (
            <Button shape="pill" variant="quiet" className="mr-2" onClick={() => void markDone(it.id)} aria-label={`Done: ${it.name}`} data-testid={`inbox-done-${it.id}`}>
              Done
            </Button>
          )}
        </>
      }
      below={
        <>
          {approval && (
            <RowApproval
              sessionId={it.id}
              keys={active}
              settled={settled}
              onOpen={onOpen}
            />
          )}
        </>
      }
    >
      <span className="flex min-w-0 items-center gap-2.5 @max-[32rem]:flex-wrap @max-[32rem]:gap-y-0.5">
        <StateDot state={it.state} />
        <span className={`truncate text-md @max-[32rem]:grow @max-[32rem]:basis-0 ${it.unread ? 'text-ink' : 'text-ink-muted'}`}>
          {it.name}
        </span>
        <span className="truncate text-xs text-ink-faint @max-[32rem]:max-w-2/5">
          {project}
        </span>
        {!it.proposal && !it.arrival && (
          <SessionMachineTag sessionId={it.id} testId={`inbox-machine-${it.id}`} />
        )}
        <span className="ml-auto flex min-w-0 items-center gap-2.5 @max-[32rem]:ml-0 @max-[32rem]:basis-full @max-[32rem]:pl-5">
          <span
            className={`max-w-64 truncate text-xs @max-[32rem]:max-w-none @max-[32rem]:whitespace-normal ${ANSWER_WORDS.has(state) ? 'font-medium text-ink' : 'text-ink-faint'}`}
            title={it.arrival ? state : undefined}
            data-testid={it.arrival ? `inbox-arrival-asks-${it.id}` : `inbox-state-${it.id}`}
          >
            {state}
          </span>
          <WaitingTime since={it.waitingSince} />
        </span>
      </span>
      {it.preview && !approval && (
        <span className="block truncate pl-5 pt-0.5 text-md text-ink-muted" data-testid={`inbox-preview-${it.id}`}>
          {it.preview}
        </span>
      )}
    </ListRow>
  )
}

function WaitingTime({ since }: { since: number | null }) {
  const next = useCallback((now: number) => (since === null ? null : nextWaitingTick(since, now)), [since])
  const now = useLabelNow(since === null ? null : next)
  const elapsed = since === null ? 0 : Math.max(0, now - since)
  return (
    <span className={`readout w-16 shrink-0 text-right text-xs @max-[32rem]:w-auto ${waitingTone(elapsed)}`}>
      {formatWaiting(elapsed)}
    </span>
  )
}

export function doneable(it: { state: SessionState; interruption?: Interruption | null }): boolean {
  return it.state === 'error' || inboxListing(it) === 'unread'
}

function arrivalAsks(asks: readonly string[]): string {
  return `Trusted with its project. ${appCanLines(asks).join('. ')}`
}
