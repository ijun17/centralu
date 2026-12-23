import { useRef } from 'react'
import { interruptNotice, type SessionSummary } from '@cc/core'
import { formatCount } from '../../../app/format.js'
import { useStore } from '../../../store/store.js'
import { Button } from '../../../components/Button.jsx'
import { PlanStepIcon } from '../../../components/icons.jsx'
import { formatElapsed, useElapsedNow } from '../elapsed.js'

export function ActivityRow({ sessionId, activity }: { sessionId: string; activity: SessionSummary['activity'] }) {
  const follows = useStore((s) => s.stickToBottom[sessionId] ?? true)
  const interrupt = useStore((s) => s.interrupt)
  const startedAt = useStore((s) => s.workingSince[sessionId])
  const thinkingTokens = useStore((s) => s.sessions[sessionId]?.thinkingTokens ?? null)
  const plan = useStore((s) => s.sessions[sessionId]?.plan ?? null)
  const notice = useStore((s) => interruptNotice(s.sessions[sessionId]?.backgroundTasks ?? []))
  const stop = useStore((s) => s.stopping[sessionId])
  const pressed = stop !== undefined && stop.turn === startedAt
  const unconfirmed = pressed ? stop.failed : undefined
  const stopping = pressed && unconfirmed === undefined
  const line = unconfirmed ?? notice
  const rowRef = useRef<HTMLDivElement>(null)
  const now = useElapsedNow(startedAt ?? null, rowRef)

  const seconds = startedAt == null ? 0 : Math.max(0, Math.floor((now - startedAt) / 1000))

  return (
    <div ref={rowRef} className={`py-2 ${follows ? '' : '[overflow-anchor:none]'}`} data-testid="activity-row">
      {plan && plan.length > 0 && (
        <ul className="mb-1.5 flex flex-col gap-0.5" data-testid="activity-plan">
          {plan.map((step, i) => (
            <li
              key={i}
              className={`flex items-baseline gap-1.5 text-xs ${step.status === 'inProgress' ? 'text-ink' : 'text-ink-faint'}`}
              data-testid={`plan-step-${i}`}
              data-status={step.status}
            >
              <PlanStepIcon status={step.status} />
              <span className={step.status === 'completed' ? 'line-through opacity-60' : undefined}>
                {step.text}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2">
        <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-ink" aria-hidden data-testid="activity-dot" />
        <span className="shrink-0 whitespace-nowrap text-sm text-ink-muted" data-testid="activity-label">
          {activity === 'compacting'
            ? 'Compacting context'
            : activity === 'reviewing'
              ? 'Reviewing changes'
              :
                activity === 'retrying'
                ? 'Retrying'
                : thinkingTokens
                ? `Thinking · ~${formatCount(thinkingTokens)} tokens`
                : 'Waiting for response'}
        </span>
        {seconds >= 2 && (
          <span className="readout min-w-[6.5ch] shrink-0 whitespace-nowrap text-xs text-ink-faint" data-testid="activity-elapsed">
            {formatElapsed(seconds)}
          </span>
        )}
        {line && (
          <span
            className="min-w-0 flex-1 truncate text-right text-xs text-ink-muted"
            title={line}
            data-testid={unconfirmed !== undefined ? 'interrupt-unconfirmed' : 'interrupt-background-note'}
            role={unconfirmed !== undefined ? 'status' : undefined}
          >
            {line}
          </span>
        )}
        <Button
          size="sm"
          className={`${line ? '' : 'ml-auto '}shrink-0`}
          onClick={() => void interrupt(sessionId)}
          busy={stopping}
          busyText="Stopping…"
          title={stopping ? 'Waiting for the tool to confirm the stop' : notice ? `Stop the turn — ${notice.charAt(0).toLowerCase()}${notice.slice(1)}` : 'Stop the turn'}
          data-testid="activity-interrupt"
          data-stopping={stopping || undefined}
        >
          Stop
        </Button>
      </div>
    </div>
  )
}
