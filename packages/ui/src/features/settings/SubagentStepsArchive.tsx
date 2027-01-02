import type { SubagentStepsHeld, TrashedSubagentSteps } from '@cc/protocol/client'
import { formatBytes, formatCount, formatDay } from '../../app/format.js'
import { Button } from '../../components/Button.jsx'
import { InlineConfirm } from '../../components/InlineConfirm.jsx'
import { LoadFailed } from '../../components/LoadFailed.jsx'
import { SettingsCard, SettingsEmpty } from './SettingsLayout.jsx'
import { SkeletonLines } from '../../components/Skeleton.jsx'
import { NameAndNote } from '../../components/NameAndNote.jsx'

export const stepsCount = (n: number, one: string, many: string) => `${formatCount(n)} ${n === 1 ? one : many}`

export function stepsTake(s: Pick<SubagentStepsHeld, 'runs' | 'steps' | 'bytes'>): string {
  return `${stepsCount(s.runs, 'run', 'runs')} · ${stepsCount(s.steps, 'step', 'steps')} · ${formatBytes(s.bytes)}`
}

type RowState = {
  busy: boolean
  error: string | null
}

export function SubagentStepsHeldList({
  sessions,
  unreached = [],
  error,
  onRetry,
  row,
  onMove,
}: {
  sessions: readonly SubagentStepsHeld[] | null
  unreached?: readonly { machineId: string; name: string }[]
  error: string | null
  onRetry: () => void
  row: (sessionId: string) => RowState
  onMove: (s: SubagentStepsHeld) => void
}) {
  return (
    <section data-testid="subagent-steps-held">
      <div className="px-1">
        <h3 className="text-xs font-medium text-ink-muted">Subagent steps in sessions</h3>
        <p className="mt-0.5 text-xs leading-body text-ink-faint">
          What the agents a session launched did, kept under their cards in the conversation. Moving them to the session archive
          frees the space and keeps the conversation; the cards then say where the steps went.
        </p>
      </div>
      {error ? (
        <LoadFailed what="what subagent steps take" error={error} onRetry={onRetry} className="mt-2" testId="subagent-steps-held-error" />
      ) : sessions === null ? (
        <SkeletonLines className="mt-2" label="Loading the subagent steps" />
      ) : sessions.length === 0 && unreached.length === 0 ? (
        <SettingsCard className="mt-2">
          <SettingsEmpty testId="subagent-steps-held-empty">No session keeps subagent steps</SettingsEmpty>
        </SettingsCard>
      ) : sessions.length === 0 ? null : (
        <SettingsCard as="ul" className="mt-2" testId="subagent-steps-held-list">
          {[...sessions]
            .sort((a, b) => b.bytes - a.bytes)
            .map((s) => {
              const r = row(s.sessionId)
              return (
                <settings-row key={s.sessionId} role="listitem" className="block px-4 py-2.5" data-testid={`subagent-steps-held-${s.sessionId}`}>
                  <div className="flex items-center gap-2">
                    <NameAndNote>
                      <span className="text-sm text-ink">{s.name}</span>
                      <span className="text-2xs text-ink-muted">{s.project ? s.project.name : 'No project'}</span>
                    </NameAndNote>
                    <Button
                      size="sm"
                      className="ml-auto shrink-0"
                      disabled={r.busy}
                      onClick={() => onMove(s)}
                      data-testid={`subagent-steps-move-${s.sessionId}`}
                    >
                      Archive
                    </Button>
                  </div>
                  <div className="readout mt-0.5 text-2xs text-ink-faint" data-testid={`subagent-steps-take-${s.sessionId}`}>
                    {stepsTake(s)}
                  </div>
                  {r.error && (
                    <p className="mt-1.5 text-xs leading-body text-ink" data-testid={`subagent-steps-error-${s.sessionId}`}>
                      {r.error}
                    </p>
                  )}
                </settings-row>
              )
            })}
        </SettingsCard>
      )}
      {unreached.map((m) => (
        <p key={m.machineId} className="mt-2 text-xs leading-body text-ink" data-testid={`subagent-steps-unreached-${m.machineId}`}>
          {m.name}: its sessions could not be read just now, so their subagent steps are not listed.
        </p>
      ))}
    </section>
  )
}

export function TrashedSubagentStepsRow({
  entry: s,
  busy,
  confirming,
  error,
  onRestore,
  onAskPurge,
  onPurge,
  onCancel,
}: {
  entry: TrashedSubagentSteps
  busy: boolean
  confirming: boolean
  error: string | null
  onRestore: () => void
  onAskPurge: () => void
  onPurge: () => void
  onCancel: () => void
}) {
  return (
    <settings-archived role="listitem" name={s.name} kind="steps" project={s.project?.name} time={formatDay(s.deletedAt)} className="block px-4 py-3" data-testid={`trash-steps-row-${s.sessionId}`}>
      <div className="flex items-baseline gap-2">
        <NameAndNote>
          <span className="text-sm text-ink">Subagent steps of {s.name}</span>
          <span className="text-2xs text-ink-muted">{s.project ? s.project.name : 'No project'}</span>
        </NameAndNote>
        <span className="readout ml-auto shrink-0 text-2xs text-ink-faint">{formatDay(s.deletedAt)}</span>
      </div>
      <div className="mt-0.5 text-2xs text-ink-faint" data-testid={`trash-steps-holds-${s.sessionId}`}>
        {stepsTake(s)} · the session stays
      </div>
      <div className="-ml-2 mt-1 flex">
        <Button variant="ghost" size="sm" disabled={busy} onClick={onRestore} data-testid={`trash-steps-restore-${s.sessionId}`}>
          Restore
        </Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onAskPurge} data-testid={`trash-steps-purge-${s.sessionId}`}>
          Delete for good…
        </Button>
      </div>
      {error && (
        <p className="mt-1.5 text-xs leading-body text-ink" data-testid={`trash-steps-error-${s.sessionId}`}>
          {error}
        </p>
      )}
      {confirming && (
        <InlineConfirm
          text={`Delete the subagent steps of “${s.name}” for good? ${stepsCount(s.steps, 'step leaves', 'steps leave')} this computer; the session and its conversation stay. This cannot be undone.`}
          yesLabel="Delete for good"
          tone="danger"
          busy={busy}
          onYes={onPurge}
          onNo={onCancel}
          testId="trash-confirm"
        />
      )}
    </settings-archived>
  )
}
