import { useCallback } from 'react'
import type { InboxItem } from '@cc/core'
import { CONTINUE_WORDS, inboxListing, turnStop, type Interruption, type SessionState } from '@cc/protocol/client'
import { useLabelNow } from '../../app/useLabelNow.js'
import { nextWaitingTick } from '../../app/labelClock.js'
import { Button } from '../../components/Button.js'
import { StateDot, formatWaiting, waitingTone } from '../../components/primitives.jsx'
import { useStore } from '../../store/store.js'
import { appCanLines } from '../../store/uses-lines.js'
import { SessionMachineTag } from '../machines/MachineTag.jsx'
import { RowApproval } from '../approval/RowApproval.jsx'
import { ANSWER_WORDS, inboxStateLabel } from './inboxLabel.js'

/** A session of the list: what it waits for, its time, Continue and Done, and the approval it asks, when it is a plain one */
export function InboxSessionRow({ it, project, active, settled, onOpen }: { it: InboxItem; project: string; active: boolean; settled: boolean; onOpen: () => void }) {
  const markDone = useStore((s) => s.markDone)
  const stop = turnStop(it)
  const state = it.arrival ? arrivalAsks(it.arrival.asks) : inboxStateLabel(it, stop)
  const approval = it.state === 'waiting_approval' && !it.proposal
  return (
    <li
      data-cursor={active || undefined}
      className={`@container rounded-field transition-colors ${
        active ? 'bg-surface-hover/50' : 'hover:bg-surface-hover/25'
      }`}
    >
      <div className="flex items-center">
        <button className="min-w-0 flex-1 py-2 pl-3 pr-3 text-left" onClick={onOpen} data-testid={`inbox-item-${it.id}`}>
          <span className="flex min-w-0 items-center gap-2.5 @max-[32rem]:flex-wrap @max-[32rem]:gap-y-0.5">
            <StateDot state={it.state} />
            {/* Narrow, the name takes what the line leaves and the project at most two fifths: cut, so neither wraps to a line of its own */}
            <span className={`truncate text-md @max-[32rem]:grow @max-[32rem]:basis-0 ${it.unread ? 'text-ink' : 'text-ink-muted'}`}>
              {it.name}
            </span>
            <span className="truncate text-xs text-ink-faint @max-[32rem]:max-w-2/5">
              {project}
            </span>
            {/* Which machine it waits on (#82): an approval answered here acts there. A proposal is this host's */}
            {!it.proposal && !it.arrival && (
              <SessionMachineTag sessionId={it.id} testId={`inbox-machine-${it.id}`} />
            )}
            {/*
              The state gives way with the name, so nothing runs out of the button under Continue (#2455). Narrow, the state and
              time take a line of their own under the name, in from the dot, the state's words wrapping rather than cut
            */}
            <span className="ml-auto flex min-w-0 items-center gap-2.5 @max-[32rem]:ml-0 @max-[32rem]:basis-full @max-[32rem]:pl-5">
              <span
                className={`max-w-64 truncate text-xs @max-[32rem]:max-w-none @max-[32rem]:whitespace-normal ${ANSWER_WORDS.has(state) ? 'font-medium text-ink' : 'text-ink-faint'}`}
                title={it.arrival ? state : undefined}
                data-testid={it.arrival ? `inbox-arrival-asks-${it.id}` : `inbox-state-${it.id}`}
              >
                {state}
              </span>
              {/* The longer the wait, the brighter it gets — time pressure is stated without any new shape */}
              <WaitingTime since={it.waitingSince} />
            </span>
          </span>
          {/* What it last said (FR-15), under the name; an approval's line is its request, below */}
          {it.preview && !approval && (
            <span className="block truncate pl-5 pt-0.5 text-md text-ink-muted" data-testid={`inbox-preview-${it.id}`}>
              {it.preview}
            </span>
          )}
        </button>
        {/*
          Continue (#698): a turn the network, a quit or its tool cut short goes on with one message; the agent
          still has its conversation. A stop Centralu continues by itself (#1415) says when, and this sends it now.
        */}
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
        {/* Done (#669): the answer was read elsewhere or needs nothing more; marks it read without opening it */}
        {doneable(it) && (
          <Button shape="pill" variant="quiet" className="mr-2" onClick={() => void markDone(it.id)} aria-label={`Done: ${it.name}`} data-testid={`inbox-done-${it.id}`}>
            Done
          </Button>
        )}
      </div>
      {/* What the approval asks, and Allow / Deny where the card's question is a plain yes or no (#543) */}
      {approval && (
        <RowApproval
          sessionId={it.id}
          keys={active}
          settled={settled}
          onOpen={onOpen}
        />
      )}
    </li>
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

/** Rows Done applies to (#669): those listed only while unread (a finished turn, a stopped one, #698), and an error (#1549) */
export function doneable(it: { state: SessionState; interruption?: Interruption | null }): boolean {
  return it.state === 'error' || inboxListing(it) === 'unread'
}

/**
 * What an app a trusted project gained can do (#1141, `appCanLines`), for its inbox notice: it is trusted with the
 * project, so what it declares runs without asking (#2237)
 */
function arrivalAsks(asks: readonly string[]): string {
  return `Trusted with its project. ${appCanLines(asks).join('. ')}`
}
