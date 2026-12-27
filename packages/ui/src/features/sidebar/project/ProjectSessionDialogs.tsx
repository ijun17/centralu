import { backgroundCount, cardOrTurn, toolStuck, type SessionSummary } from '@cc/core'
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

      {handingOff && (
        <ConfirmHandoff
          name={sessions.find((s) => s.id === handingOff)?.name ?? 'Session'}
          tool={sessions.find((s) => s.id === handingOff)?.tool ?? defaultTool}
          toolStuck={(() => {
            const s = sessions.find((x) => x.id === handingOff)
            return s ? toolStuck(s) : false
          })()}
          working={(() => {
            const s = sessions.find((x) => x.id === handingOff)
            return s ? cardOrTurn(s) !== null : false
          })()}
          backgroundTasks={backgroundCount(sessions.find((x) => x.id === handingOff)?.backgroundTasks ?? [])}
          onCancel={() => setHandingOff(null)}
          onConfirm={(tool, deleteOld) => {
            void handoffSession(handingOff, { tool, deleteOld })
            setHandingOff(null)
          }}
        />
      )}
    </>
  )
}
