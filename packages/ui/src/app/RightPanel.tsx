import { evidencePanelStands, useStore } from '../store/store.js'
import { AssistantSessions } from '../features/assistant/AssistantSessions.jsx'
import { EvidencePanel } from '../features/evidence/EvidencePanel.jsx'

export function RightPanel() {
  const evidence = useStore(evidencePanelStands)
  return (
    <>
      {evidence && <EvidencePanel />}
      <AssistantSessions />
    </>
  )
}
