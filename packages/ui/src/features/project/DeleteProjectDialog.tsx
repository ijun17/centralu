import { useEffect, useState } from 'react'
import { errorMessage, type ProjectInfo } from '@cc/protocol/client'
import { isAway } from '@cc/core'
import { useStore } from '../../store/store.js'
import { useMachineName } from '../../store/selectors.js'
import { Modal } from '../../components/Modal.jsx'
import { Button } from '../../components/Button.jsx'
import { TextInput } from '../../components/TextField.jsx'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { awayNote, folderNote, type DeleteOutlook } from './deleteNote.js'

const OUTLOOK_WAIT_MS = 3000

export function DeleteProjectDialog({ project, onClose }: { project: ProjectInfo; onClose: () => void }) {
  const deleteProject = useStore((s) => s.deleteProject)
  const [typed, setTyped] = useState('')
  const [filesTicked, setWithFiles] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const platform = usePlatform()
  const [outlook, setOutlook] = useState<DeleteOutlook | 'pending' | null>('pending')
  useEffect(() => {
    let current = true
    const gaveUp = setTimeout(() => current && setOutlook(null), OUTLOOK_WAIT_MS)
    platform.projects.deleteOutlook(project.id).then(
      (r) => current && setOutlook(r.folder),
      () => current && setOutlook(null),
    )
    return () => {
      current = false
      clearTimeout(gaveUp)
    }
  }, [platform, project.id])
  const away = useStore((s) => isAway(project, s.machines))
  const machineName = useMachineName(project.machine)
  const offersTrash = useStore((s) => !project.machine || s.machines[project.machine]?.trashesFolders === true)
  const withFiles = filesTicked && offersTrash && !away
  const onMachine = project.machine && machineName ? ` on ${machineName}` : ''
  const armed = typed.trim() === project.name

  return (
    <Modal onClose={onClose} testId="delete-project-dialog">
      <form
        className="w-[420px] max-w-[calc(92vw/var(--text-zoom))] rounded-lg border border-line bg-surface-side p-4 shadow-(--shadow-modal)"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!armed || busy || outlook === 'pending') return
          setBusy(true)
          setError(null)
          try {
            await deleteProject(project.id, withFiles)
            onClose()
          } catch (err) {
            setError(errorMessage(err))
            setBusy(false)
          }
        }}
      >
        <h2 className="text-md font-medium text-ink">
          Delete project <span className="text-ink-faint">·</span>{' '}
          <span className="text-ink-muted">{project.name}</span>
        </h2>

        {withFiles ? (
          <p
            className="mt-2 rounded-md border border-danger bg-danger-bg px-2.5 py-2 text-xs leading-body text-ink"
            data-testid="delete-project-warning"
          >
            The folder itself goes to the Trash{onMachine} —{' '}
            <span className="readout text-ink-muted">{project.path}</span> and everything inside it,{' '}
            <span className="text-danger">including work the agents have not committed</span>. Its sessions go
            to Centralu’s session archive.
          </p>
        ) : (
          <p className="mt-2 text-xs leading-body text-ink-muted" data-testid="delete-project-note">
            The project leaves Centralu with its always-allow rules and usage. Its sessions go to Centralu’s
            session archive — Settings → Archive deletes them for good.{' '}
            <span className="text-ink" data-testid="delete-project-folder-note">
              {folderNote(project, outlook)}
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
          <label
            className={`mt-3 flex items-start gap-2 text-xs ${
              away ? 'cursor-default text-ink-faint' : withFiles ? 'cursor-pointer text-danger' : 'cursor-pointer text-ink-muted hover:text-ink'
            }`}
            data-testid="delete-project-files-toggle"
          >
            <input
              type="checkbox"
              className={`mt-0.5 ${withFiles ? 'accent-danger' : 'accent-ink-muted'}`}
              checked={withFiles}
              disabled={away}
              onChange={(e) => setWithFiles(e.target.checked)}
            />
            <span>
              Move the folder to the Trash{onMachine} too
              {away && machineName && (
                <span className="block" data-testid="delete-project-files-away">
                  {machineName} is not connected, so its folder can only stay.
                </span>
              )}
            </span>
          </label>
        )}

        <label className="mt-3 block text-xs text-ink-muted" htmlFor="delete-project-name">
          Type <span className="readout text-ink">{project.name}</span> to confirm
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

        {error && (
          <p
            className="mt-3 rounded-md border border-line bg-surface-raised px-2.5 py-2 text-xs leading-body text-ink"
            data-testid="delete-project-error"
          >
            {error}
          </p>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-sm text-ink-faint transition-colors hover:text-ink"
          >
            Cancel
          </button>
          <Button type="submit" variant="danger" disabled={!armed || busy || outlook === 'pending'} data-testid="delete-project-confirm">
            {busy ? 'Deleting…' : withFiles ? 'Delete and trash folder' : 'Delete'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
