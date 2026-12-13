import { backgroundCount, isInTurn, type SessionSummary } from '@cc/core'
import { useStore } from '../../store/store.js'
import { Modal } from '../../components/Modal.jsx'
import { Button } from '../../components/Button.jsx'
import { ConfirmHandoff } from '../sidebar/dialogs/ConfirmHandoff.jsx'

export type AssistantAsk = 'handoff' | 'reset'

export function AssistantDialogs({ session, ask, onDone }: { session: SessionSummary; ask: AssistantAsk; onDone: () => void }) {
  if (ask === 'reset') {
    return (
      <ConfirmResetAssistant
        onCancel={onDone}
        onConfirm={() => {
          void useStore.getState().resetAssistant()
          onDone()
        }}
      />
    )
  }
  return (
    <ConfirmHandoff
      assistant
      name={session.name}
      tool={session.tool}
      dead={session.state === 'error' || !!session.limit}
      working={isInTurn(session.state)}
      backgroundTasks={backgroundCount(session.backgroundTasks ?? [])}
      onCancel={onDone}
      onConfirm={(tool) => {
        void useStore.getState().handoffSession(session.id, { tool, deleteOld: true })
        onDone()
      }}
    />
  )
}

function ConfirmResetAssistant({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }) {
  return (
    <Modal onClose={onCancel} testId="confirm-reset-assistant">
      <div className="w-[380px] max-w-[calc(90vw/var(--text-zoom))] rounded-lg border border-line bg-surface-side p-4 shadow-(--shadow-modal)">
        <p className="text-md text-ink">Reset the Assistant?</p>
        <p className="mt-2 text-xs leading-body text-ink-muted">
          Its conversation moves to the archive, where it stays readable. A new Assistant starts with the same settings; the
          sessions it started and its open mail go to the new one.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button className="rounded-md px-2 py-1 text-sm text-ink-faint hover:text-ink" onClick={onCancel}>
            Cancel
          </button>
          <Button variant="primary" onClick={onConfirm} data-testid="confirm-reset-assistant-yes">
            Reset
          </Button>
        </div>
      </div>
    </Modal>
  )
}
