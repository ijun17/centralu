import { ChooseFolder } from '../features/project/FolderMissing.jsx'
import { NewSessionDialog } from '../features/project/NewSessionDialog.jsx'
import { useStore } from '../store/store.js'

export function AskedDialogs() {
  const newSessionFor = useStore((s) => s.newSessionFor)
  return (
    <>
      {newSessionFor && <NewSessionDialog key={newSessionFor} projectId={newSessionFor} onClose={() => useStore.getState().openNewSession(null)} />}
      <ChooseFolder />
    </>
  )
}
