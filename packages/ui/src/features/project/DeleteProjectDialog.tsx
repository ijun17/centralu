import { useState } from 'react'
import { errorMessage, type ProjectInfo } from '@cc/protocol/client'
import { isAway } from '@cc/core'
import { useStore } from '../../store/store.js'
import { useMachineName } from '../../store/selectors.js'
import { CheckRow } from '../../components/CheckRow.jsx'
import { Dialog } from '../../components/Dialog.jsx'
import { Button } from '../../components/Button.jsx'
import { TextInput } from '../../components/TextField.jsx'
import { awayNote } from './deleteNote.js'

const SESSIONS_LEAVE = 'Their worktrees are deleted if nothing in them is unsaved. The tools keep their conversation files.'

export function DeleteProjectDialog({ project, onClose }: { project: ProjectInfo; onClose: () => void }) {
  const deleteProject = useStore((s) => s.deleteProject)
  const [typed, setTyped] = useState('')
  const [filesTicked, setWithFiles] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const away = useStore((s) => isAway(project, s.machines))
  const machineName = useMachineName(project.machine)
  const offersTrash = useStore((s) => !project.machine || s.machines[project.machine]?.trashesFolders === true)
  const withFiles = filesTicked && offersTrash && !away
  const onMachine = project.machine && machineName ? ` on ${machineName}` : ''
  const armed = typed.trim() === project.name

  const remove = async () => {
    if (!armed || busy) return
    setBusy(true)
    setError(null)
    try {
      await deleteProject(project.id, withFiles)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <Dialog
      title={
        <>
          Delete project <span className="text-ink-faint">·</span> <span className="text-ink-muted">{project.name}</span>
        </>
      }
      onClose={onClose}
      onSubmit={() => void remove()}
      error={error}
      errorTestId="delete-project-error"
      action={
        <Button type="submit" variant="danger" disabled={!armed || busy} data-testid="delete-project-confirm">
          {busy ? 'Deleting…' : withFiles ? 'Delete and trash folder' : 'Delete'}
        </Button>
      }
      testId="delete-project-dialog"
    >
      {withFiles ? (
        <p className="rounded-md border border-danger bg-danger-bg px-2.5 py-2 text-ink" data-testid="delete-project-warning">
          The folder itself goes to the Trash{onMachine} — <span className="font-mono text-ink-muted">{project.path}</span> and
          everything inside it, <span className="text-danger">including work the agents have not committed</span>. Its sessions
          go to Centralu’s session archive. {SESSIONS_LEAVE}
        </p>
      ) : (
        <p data-testid="delete-project-note">
          The project leaves Centralu with its usage. Its sessions go to Centralu’s
          session archive — Settings → Archive deletes them for good. {SESSIONS_LEAVE}{' '}
          <span className="text-ink" data-testid="delete-project-folder-note">
            The folder on disk is left alone.
          </span>
          {away && machineName && (
            <span className="text-ink" data-testid="delete-project-away-note">
              {' '}
              {awayNote(machineName)}
            </span>
          )}
        </p>
      )}

      {offersTrash && (
        <CheckRow
          danger
          checked={withFiles}
          disabled={away}
          onChange={setWithFiles}
          hint={away && machineName && <span data-testid="delete-project-files-away">{machineName} is not connected, so its folder can only stay.</span>}
          testId="delete-project-files-toggle"
        >
          Move the folder to the Trash{onMachine} too
        </CheckRow>
      )}

      <div>
        <label htmlFor="delete-project-name">
          Type <span className="font-mono text-ink">{project.name}</span> to confirm
        </label>
        <TextInput
          id="delete-project-name"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoFocus
          spellCheck={false}
          autoComplete="off"
          data-testid="delete-project-name-input"
          font="mono"
          className="mt-1 w-full"
        />
      </div>
    </Dialog>
  )
}
