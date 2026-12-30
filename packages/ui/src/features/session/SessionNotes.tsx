import { useMemo, useState } from 'react'
import type { SessionSummary } from '@cc/core'
import { CONTINUE_WORDS, continuable, turnStop, type CardFacts, type Interruption, type SessionState, type ToolName, type TurnStop } from '@cc/protocol/client'
import { lastTurnRefusedModel, useStore, type AppState } from '../../store/store.js'
import { isFolderMissing, useMachineName, useToolMeta } from '../../store/selectors.js'
import { worksInProjectFolder } from '../../store/names.js'
import { handoffBarred } from '../../store/sessions/handoff.js'
import { turnStopLabel } from '../../components/primitives.jsx'
import { useNowUntil } from '../../app/useLabelNow.js'
import { useHeld, usePresence } from '../../components/presence.js'
import { Button } from '../../components/Button.jsx'
import { Surface } from '../../components/Surface.jsx'
import { ChooseFolderButton } from '../project/FolderMissing.jsx'
import { ConfirmHandoff, useOwnHeir } from '../sidebar/dialogs/ConfirmHandoff.jsx'
import { AutoContinueWait } from './AutoContinueWait.jsx'

const NOTE = 'mb-2 px-3 py-1.5 text-xs'

type NotedSession = CardFacts & Pick<SessionSummary, 'id' | 'projectId' | 'worktree'> & { state: SessionState; live: boolean; interruption?: Interruption | null }

export type AsleepNote = 'waking' | 'project' | 'folder' | 'conversation' | 'failed'

function asleepNote(s: AppState, session: NotedSession): AsleepNote | null {
  if (s.resuming[session.id]) return 'waking'
  if (worksInProjectFolder(session, s.projects[session.projectId ?? '']) && isFolderMissing(s, session.projectId)) return 'project'
  const error = s.wakeError[session.id]
  return error?.reason ? (error.cannotOpen ?? 'failed') : null
}

export function useSessionNotes(session: NotedSession | undefined, away: boolean) {
  const asleep = useStore((s) => (session && !away && !session.live ? asleepNote(s, session) : null))
  const state = session?.state
  const { interruption, pendingApproval, pendingQuestions } = session ?? {}
  const stop = useMemo(() => (state && !away ? turnStop({ state, interruption, pendingApproval, pendingQuestions }) : null), [state, interruption, pendingApproval, pendingQuestions, away])
  return {
    stop,
    asleep,
    hasButton: stop !== null || (asleep !== null && asleep !== 'waking'),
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
      inert={note.leaving}
      data-testid="stop-note"
      data-kind={stop.kind}
    >
      {plain.shown && said && (
        <div
          className={`${plain.leaving ? 'cc-fade-out pointer-events-none' : 'cc-fade'} col-start-1 row-start-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1`}
          inert={plain.leaving}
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

function asleepWords(kind: AsleepNote, session: SessionSummary, tool: string, barred: string | null): [what: string, then: string] {
  switch (kind) {
    case 'waking':
      return ['', 'Waking session…']
    case 'failed':
      return ['', 'Could not resume']
    case 'project':
      return ["This project's folder was not found.", 'Choose where it is now to go on.']
    case 'folder':
      return session.worktree
        ? ["This session's worktree was not found.", barred ?? "A new session can go on in the project's folder."]
        : ["This session ran in the project's old folder.", barred ?? 'A new session can go on in the new one.']
    case 'conversation':
      return [`${tool} can no longer open this conversation.`, barred ?? 'A new session can go on from what is kept here.']
  }
}

export function DormantNote({ session, note }: { session: SessionSummary; note: AsleepNote | null }) {
  const { shown, leaving } = usePresence(note !== null)
  const kind = useHeld(note)
  const error = useStore((s) => s.wakeError[session.id])
  const locked = useStore((s) => !!s.wakeLocked[session.id])
  const project = useStore((s) => (session.projectId ? s.projects[session.projectId] : undefined))
  const barred = useStore((s) => handoffBarred(s, session))
  const tool = useToolMeta(session.tool).label
  if (!shown || !kind) return null
  const [what, then] = asleepWords(kind, session, tool, barred)
  return (
    <Surface
      className={`${leaving ? 'cc-fade-out' : 'cc-fade pointer-events-auto'} leading-body text-ink-muted ${NOTE}`}
      inert={leaving}
      role="status"
      data-testid="dormant-note"
      data-kind={kind}
    >
      <div key={kind} className="cc-fade flex items-center gap-2">
        <span className={`min-w-0 flex-1 break-words ${kind === 'waking' ? 'text-ink-faint' : ''}`}>
          {what && <strong className="font-medium text-ink">{what} </strong>}
          {then}
          {kind === 'failed' && error && !error.saidByLine && ` — ${error.reason}`}
        </span>
        {kind === 'failed' && !locked && (
          <Button size="sm" className="shrink-0" onClick={() => void useStore.getState().wake(session.id)} data-testid="dormant-retry">
            Retry
          </Button>
        )}
        {kind === 'project' && project && <ChooseFolderButton project={project} />}
        {(kind === 'folder' || kind === 'conversation') && !barred && <HandoffButton session={session} />}
      </div>
    </Surface>
  )
}

function HandoffButton({ session }: { session: SessionSummary }) {
  const own = useOwnHeir(session)
  const busy = useStore((s) => !!s.replacing[session.id])
  const [asking, setAsking] = useState(false)
  const handOff = (tool: ToolName, deleteOld: boolean) => {
    setAsking(false)
    void useStore.getState().handoffSession(session.id, { tool, deleteOld })
  }
  return (
    <>
      <Button size="sm" className="shrink-0" busy={busy} busyText="Handing off…" onClick={() => (own ? handOff(own, true) : setAsking(true))} data-testid="dormant-handoff">
        Hand off
      </Button>
      {asking && <ConfirmHandoff session={session} onConfirm={handOff} onCancel={() => setAsking(false)} />}
    </>
  )
}
