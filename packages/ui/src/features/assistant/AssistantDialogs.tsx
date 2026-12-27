import { backgroundCount, cardOrTurn, toolStuck, type SessionSummary } from '@cc/core'
import { useStore } from '../../store/store.js'
import { Dialog } from '../../components/Dialog.jsx'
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
      toolStuck={toolStuck(session)}
      working={cardOrTurn(session) !== null}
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
    <Dialog
      title="Reset the Assistant?"
      testId="confirm-reset-assistant"
      onClose={onCancel}
      action={
        <Button variant="primary" onClick={onConfirm} data-testid="confirm-reset-assistant-yes">
          Reset
        </Button>
      }
    >
      <p>
        Its conversation moves to the archive, where it stays readable. A new Assistant starts with the same settings; the
        sessions it started and its open mail go to the new one.
      </p>
    </Dialog>
  )
}
