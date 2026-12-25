import { turnStop, type AgentLook, type BackgroundTask, type Interruption, type SessionState, type ToolName } from '@cc/protocol/client'
import { useToolMeta } from '../../../store/selectors.js'
import { Tooltip, interruptionLabel, stateLabel, turnStopLabel } from '../../../components/primitives.jsx'
import { backgroundNote } from '../../session/BackgroundTasks.jsx'
import { usePresence } from '../../../components/presence.js'

export function ToolMark({
  tool,
  state,
  look,
  asleep = false,
  interruption = null,
  background,
}: {
  tool: ToolName
  state: SessionState
  look: AgentLook
  asleep?: boolean
  interruption?: Interruption | null
  background?: { tasks: readonly BackgroundTask[]; testId: string }
}) {
  const meta = useToolMeta(tool)
  const note = background ? backgroundNote(background.tasks) : null
  const dot = usePresence(note !== null)
  const stop = turnStop({ state, interruption })
  const why = stop && stop.kind !== 'error' ? turnStopLabel(stop, Date.now()) : interruption?.reason === 'reconnecting' ? interruptionLabel(interruption) : null
  const base = `${meta.label} · ${stateLabel(state)}${why ? ` · ${why}` : ''}`
  const lines = note ? [`${base} · ${note.summary}`, ...note.running] : [base]
  const label = lines.join('\n')

  return (
    <Tooltip
      content={
        <>
          {base}
          {note && ` · ${note.summary}`}
          {note?.running.map((line, i) => (
            <span key={i} className="block">
              {line}
            </span>
          ))}
        </>
      }
      testId={`tool-mark-tip-${tool}`}
      className="shrink-0"
    >
      <span
        className="cc-mark relative shrink-0 rounded-md"
        data-look={look}
        aria-label={label}
        data-testid={`tool-mark-${tool}`}
        data-state={state}
        data-interruption={interruption?.reason}
        data-asleep={asleep || undefined}
      >
        <span
          className="cc-chip cc-chip-letter flex size-[14px] items-center justify-center rounded-sm border border-line-strong text-2xs font-semibold leading-none text-ink"
        >
          {meta.mark}
        </span>
        {background && dot.shown && <BackgroundDot testId={background.testId} leaving={dot.leaving} />}
      </span>
    </Tooltip>
  )
}

export function BackgroundDot({ testId, leaving = false }: { testId: string; leaving?: boolean }) {
  return (
    <span
      aria-hidden
      className={`absolute -bottom-px -right-px size-[5px] rounded-full bg-ink-faint ring-[1.5px] ring-surface-side ${leaving ? 'cc-fade-out' : 'cc-fade'}`}
      data-testid={testId}
      data-leaving={leaving || undefined}
    />
  )
}
