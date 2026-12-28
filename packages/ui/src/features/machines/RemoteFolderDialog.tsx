import { errorMessage, type ProjectInfo } from '@cc/protocol/client'
import { useState } from 'react'
import { useStore } from '../../store/store.js'
import { useMachineName } from '../../store/selectors.js'
import { Dialog } from '../../components/Dialog.jsx'
import { Button } from '../../components/Button.jsx'
import { TextField } from '../../components/TextField.jsx'

export function RemoteFolderDialog({ machine, project, onClose }: { machine: string; project?: ProjectInfo; onClose: () => void }) {
  const name = useMachineName(machine)
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const add = async () => {
    const at = path.trim()
    if (!at) return
    setBusy(true)
    setError(null)
    try {
      await (project ? useStore.getState().setProjectFolder(project.id, at) : useStore.getState().addProject(at, machine))
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      title={
        <>
          {project ? "Choose the project's folder" : 'Add a project'} <span className="text-ink-faint">·</span> <span className="text-ink-muted">{name}</span>
        </>
      }
      onClose={onClose}
      onSubmit={() => void add()}
      error={error}
      errorTestId="add-remote-project-error"
      action={
        <Button type="submit" variant="primary" disabled={!path.trim()} busy={busy} busyText={project ? 'Choosing…' : 'Adding…'} data-testid="add-remote-project-confirm">
          {project ? 'Choose folder' : 'Add project'}
        </Button>
      }
      testId="add-remote-project-dialog"
    >
      <p>{project ? `Where ${project.name} is now` : 'A folder'} on {name}. Its agents, files and terminals run there.</p>
      <TextField
        label="Folder"
        hint={`its path on ${name}, as that machine writes it`}
        autoFocus
        value={path}
        onChange={(e) => setPath(e.target.value)}
        placeholder="/home/me/project"
        spellCheck={false}
        autoComplete="off"
        font="mono"
        data-testid="add-remote-project-path"
      />
    </Dialog>
  )
}
