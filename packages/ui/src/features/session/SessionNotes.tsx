import { useMemo } from 'react'
import { CONTINUE_WORDS, continuable, turnStop, type CardFacts, type Interruption, type SessionState, type TurnStop } from '@cc/protocol/client'
import { lastTurnRefusedModel, useStore } from '../../store/store.js'
import { useMachineName } from '../../store/selectors.js'
import { turnStopLabel } from '../../components/primitives.jsx'
import { useNowUntil } from '../../app/useLabelNow.js'
import { useHeld, usePresence } from '../../components/presence.js'
import { Button } from '../../components/Button.jsx'
import { Surface } from '../../components/Surface.jsx'
import { AutoContinueWait } from './AutoContinueWait.jsx'

const NOTE = 'mb-2 px-3 py-1.5 text-xs'

type NotedSession = CardFacts & { id: string; state: SessionState; live: boolean; interruption?: Interruption | null }

export function useSessionNotes(session: NotedSession | undefined, away: boolean) {
  const waking = useStore((s) => !!(session && s.resuming[session.id]))
  const wakeError = useStore((s) => (session ? s.wakeError[session.id]?.reason : undefined))
  const state = session?.state
  const { interruption, pendingApproval, pendingQuestions } = session ?? {}
  const stop = useMemo(() => (state && !away ? turnStop({ state, interruption, pendingApproval, pendingQuestions }) : null), [state, interruption, pendingApproval, pendingQuestions, away])
  const dormant = !!session && !away && !session.live
  return {
    stop,
    dormant,
    hasButton: stop !== null || (dormant && !!wakeError && !waking),
  }
}

export function AwayNote({ machine }: { machine: string | null }) {
  const name = useMachineName(machine) ?? 'Its machine'
  return (
    <Surface as="p" className={`pointer-events-auto text-ink-faint ${NOTE}`} data-testid="away-note">
      {name} is away — this is what was last heard from it. It picks up again when the machine reconnects.
    </Surface>
  )
}

export function StopNote({ sessionId, stop: current }: { sessionId: string; stop: TurnStop | null }) {
  const send = useStore((s) => s.send)
  const done = useStore((s) => s.markDone)
  const note = usePresence(current !== null)
  const stop = useHeld(current)
  const plain = usePresence(stop?.kind !== 'wait')
  const said = useHeld(stop?.kind === 'wait' ? null : stop)
  const now = useNowUntil(said?.kind === 'stopped' ? said.resetAt : undefined)
  const pickModel = useHeld(
    useStore((s) => (current ? (current.kind === 'error' || (current.kind === 'stopped' && current.error)) && lastTurnRefusedModel(s.chat[sessionId]) : null)),
  )
  if (!note.shown || !stop) return null
  return (
    <Surface
      className={`${note.leaving ? 'cc-fade-out' : 'cc-fade pointer-events-auto'} grid grid-cols-1 leading-body text-ink-muted ${NOTE}`}
      aria-hidden={note.leaving || undefined}
      data-testid="stop-note"
      data-kind={stop.kind}
    >
      {plain.shown && said && (
        <div
          className={`${plain.leaving ? 'cc-fade-out pointer-events-none' : 'cc-fade'} col-start-1 row-start-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1`}
          aria-hidden={plain.leaving || undefined}
        >
          <span className="min-w-0 flex-[1_1_auto] break-words text-ink" data-testid="stop-note-words">
            {turnStopLabel(said, now)}
            {pickModel && ' · pick another model'}
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            {continuable(said) && (
              <Button
                size="sm"
                className="shrink-0"
                onClick={() => void send(sessionId, CONTINUE_WORDS)}
                title={`Sends "${CONTINUE_WORDS}"`}
                data-testid="stop-note-continue"
              >
                Continue
              </Button>
            )}
            {pickModel && (
              <Button
                size="sm"
                className="shrink-0"
                onClick={() => useStore.getState().requestSettingsMenu(sessionId)}
                data-testid="stop-note-pick-model"
              >
                Pick another model
              </Button>
            )}
            {(said.kind === 'error' || said.error) && (
              <Button
                size="sm"
                className="shrink-0"
                onClick={() => void done(sessionId)}
                title="Clears the error mark. Nothing is stopped or sent."
                data-testid="stop-note-done"
              >
                Done
              </Button>
            )}
          </span>
        </div>
      )}
      <AutoContinueWait sessionId={sessionId} wait={stop.kind === 'wait' ? stop : null} className="col-start-1 row-start-1" />
    </Surface>
  )
}

export function DormantNote({ sessionId }: { sessionId: string }) {
  const waking = useStore((s) => !!s.resuming[sessionId])
  const error = useStore((s) => s.wakeError[sessionId]?.reason)
  const locked = useStore((s) => !!s.wakeLocked[sessionId])
  const said = useStore((s) => !!s.wakeError[sessionId]?.saidByLine)
  const wake = useStore((s) => s.wake)

  if (error && !waking) {
    return (
      <Surface
        as="p"
        className={`pointer-events-auto flex items-center gap-2 leading-body text-ink-muted ${NOTE}`}
        data-testid="dormant-note"
      >
        <span className="min-w-0 flex-1 break-words">{said ? 'Could not resume' : `Could not resume — ${error}`}</span>
        {!locked && (
          <Button
            size="sm"
            className="shrink-0"
            onClick={() => void wake(sessionId)}
            data-testid="dormant-retry"
          >
            Retry
          </Button>
        )}
      </Surface>
    )
  }

  if (!waking) return null
  return (
    <Surface as="p" className={`pointer-events-auto text-ink-faint ${NOTE}`} data-testid="dormant-note">
      Waking session…
    </Surface>
  )
}
