import type { SessionSummary } from '@cc/core'
import { useStore } from '../../../store/store.js'
import { ConfirmHandoff } from '../dialogs/ConfirmHandoff.jsx'
import { ConfirmDelete } from '../dialogs/ConfirmDelete.jsx'

export function ProjectSessionDialogs({
  defaultTool,
  sessions,
  confirming,
  setConfirming,
  handingOff,
  setHandingOff,
}: {
  defaultTool: string
  sessions: SessionSummary[]
  confirming: string | null
  setConfirming: (id: string | null) => void
  handingOff: string | null
  setHandingOff: (id: string | null) => void
}) {
  const deleteSession = useStore((s) => s.deleteSession)
  const handoffSession = useStore((s) => s.handoffSession)
  const heldOff = sessions.find((s) => s.id === handingOff)
  return (
    <>
      {confirming && (
        <ConfirmDelete
          sessionId={confirming}
          name={sessions.find((s) => s.id === confirming)?.name ?? 'Session'}
          tool={sessions.find((s) => s.id === confirming)?.tool ?? defaultTool}
          onCancel={() => setConfirming(null)}
          onDone={() => setConfirming(null)}
          onConfirm={(deleteWorktree, deleteExternal) => {
            void deleteSession(confirming, deleteWorktree, deleteExternal)
            setConfirming(null)
          }}
        />
      )}

      {heldOff && (
        <ConfirmHandoff
          session={heldOff}
          onCancel={() => setHandingOff(null)}
          onConfirm={(tool, deleteOld) => {
            void handoffSession(heldOff.id, { tool, deleteOld })
            setHandingOff(null)
          }}
        />
      )}
    </>
  )
}
