import { useRef } from 'react'
import type { SessionSummary } from '@cc/core'
import { useStore } from '../../../store/store.js'
import { currentStop } from '../../../store/selectors.js'
import { PlanStepIcon } from '../../../components/icons.jsx'
import { formatElapsed, useElapsedNow } from '../elapsed.js'
import { factText } from '../../../page/facts.js'

export type Turn = { sessionId: string; call: string | null }

const ACTIVITY: Record<NonNullable<SessionSummary['activity']>, string> = {
  compacting: 'Compacting context',
  reviewing: 'Reviewing changes',
  retrying: 'Retrying',
}

export function TurnLine({ sessionId, call, planned }: Turn & { planned: boolean }) {
  const follows = useStore((s) => s.stickToBottom[sessionId] ?? true)
  return (
    <div className={follows ? undefined : '[overflow-anchor:none]'}>
      {planned && <TurnPlan sessionId={sessionId} />}
      <div className="cc-fade flex py-1">
        <TurnState sessionId={sessionId} call={call} />
      </div>
    </div>
  )
}

const STEP_STATE = { pending: 'pending', inProgress: 'working', completed: 'finished' } as const

export function TurnPlan({ sessionId }: { sessionId: string }) {
  const plan = useStore((s) => s.sessions[sessionId]?.plan ?? null)
  if (!plan?.length) return null
  return (
    <turn-plan role="list" className="mb-1.5 flex flex-col gap-0.5" data-testid="turn-plan">
      {plan.map((step, i) => (
        <plan-step
          key={i}
          role="listitem"
          text={factText(step.text)}
          state={STEP_STATE[step.status]}
          className={`flex items-baseline gap-1.5 text-xs ${step.status === 'inProgress' ? 'text-ink' : 'text-ink-faint'}`}
          data-testid={`plan-step-${i}`}
        >
          <PlanStepIcon status={step.status} />
          <span className={step.status === 'completed' ? 'line-through opacity-60' : undefined}>
            {step.text}
          </span>
        </plan-step>
      ))}
    </turn-plan>
  )
}

export function TurnState({ sessionId, call }: Turn) {
  const startedAt = useStore((s) => s.workingSince[sessionId])
  const activity = useStore((s) => s.sessions[sessionId]?.activity ?? null)
  const thinking = useStore((s) => !!s.sessions[sessionId]?.thinking)
  const unconfirmed = useStore((s) => currentStop(s, sessionId)?.failed)
  const ref = useRef<HTMLDivElement>(null)
  const now = useElapsedNow(startedAt ?? null, ref)
  const seconds = startedAt == null ? 0 : Math.max(0, Math.floor((now - startedAt) / 1000))
  const state = activity ? ACTIVITY[activity] : (call ?? (thinking ? 'Thinking' : 'Waiting for response'))

  return (
    <turn-line
      ref={ref}
      className="flex min-w-0 grow items-center gap-2 text-xs text-ink-muted"
      data-testid="turn-state"
    >
      <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-ink" aria-hidden />
      {unconfirmed === undefined ? (
        <span className="min-w-0 truncate" title={state} data-testid="turn-label">
          {state}
        </span>
      ) : (
        <span className="min-w-0" role="status" data-testid="interrupt-unconfirmed">
          {unconfirmed}
        </span>
      )}
      {seconds >= 2 && (
        <span className="readout shrink-0 whitespace-nowrap text-ink-faint" data-testid="turn-elapsed">
          {formatElapsed(seconds)}
        </span>
      )}
    </turn-line>
  )
}
