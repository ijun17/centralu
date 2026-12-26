import { useStore } from '../store/store.js'
import { AssistantSessions } from '../features/assistant/AssistantSessions.jsx'
import { EvidencePanel } from '../features/evidence/EvidencePanel.jsx'

export function RightPanel() {
  const view = useStore((s) => s.view)
  return (
    <>
      {view === 'focus' && <EvidencePanel />}
      <AssistantSessions />
    </>
  )
}
