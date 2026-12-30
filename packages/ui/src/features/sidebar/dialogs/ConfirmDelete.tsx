import { useEffect, useRef, useState } from 'react'
import type { ToolName, WorktreeChoice } from '@cc/protocol/client'
import { usePlatform } from '../../../app/PlatformProvider.jsx'
import { useDeletesConversationFile, useToolMeta } from '../../../store/selectors.js'
import { CheckRow } from '../../../components/CheckRow.jsx'
import { Dialog } from '../../../components/Dialog.jsx'
import { Button } from '../../../components/Button.jsx'
import { worktreeLosses, worktreeSeen } from '../../../app/worktreeLosses.js'
import { useLoad } from '../../../app/useLoad.js'
import { useStore } from '../../../store/store.js'

export function ConfirmDelete({
  sessionId,
  name,
  tool,
  onConfirm,
  onDone,
  onCancel,
}: {
  sessionId: string
  name: string
  tool: ToolName
  onConfirm: (worktree: WorktreeChoice | undefined, deleteExternal: boolean) => void
  onDone: () => void
  onCancel: () => void
}) {
  const platform = usePlatform()
  const toolLabel = useToolMeta(tool).label
  const [fileChosen, setDeleteExternal] = useState(true)
  const deletesFile = useDeletesConversationFile(tool)
  const deleteExternal = deletesFile && fileChosen

  const readWorktree = () => platform.agents.worktreeStatus({ sessionId }).catch(() => null)
  const { data: wt, reload } = useLoad(readWorktree, [platform, sessionId])
  const lost = worktreeLosses(wt)
  const [worktreeChosen, setDeleteWorktree] = useState<boolean | null>(null)
  const deleteWorktree = !!wt && !wt.stays && (worktreeChosen ?? lost.length === 0)
  const choice = !deleteWorktree ? 'keep' : lost.length > 0 ? 'delete' : undefined
  const read = useLoad(() => platform.agents.archiveLosses({ sessionId }).then((r) => r.asks), [platform, sessionId]).data
  const [found, setFound] = useState<string[]>([])
  const losses = found.length > 0 ? found : (read ?? [])
  const asking = useRef(false)
  const open = useRef(true)
  useEffect(() => {
    open.current = true
    return () => {
      open.current = false
    }
  }, [])
  const ask = async () => {
    if (worktreeSeen((await readWorktree()) ?? undefined) !== worktreeSeen(wt)) return reload()
    if (!open.current) return
    if (losses.length > 0) return onConfirm(choice, deleteExternal)
    const lines = await useStore.getState().archiveSession(sessionId, choice, deleteExternal)
    if (!open.current) return
    if (lines === null) onDone()
    else if (lines.length > 0) setFound(lines)
    else onConfirm(choice, deleteExternal)
  }
  const archive = () => {
    if (asking.current) return
    asking.current = true
    void ask().finally(() => (asking.current = false))
  }
  return (
    <Dialog
      title="Archive this session?"
      onClose={onCancel}
      action={
        <Button variant="primary" onClick={archive} data-testid="confirm-delete-yes">
          Archive
        </Button>
      }
      testId="confirm-delete"
    >
      <p className="truncate text-sm">{name}</p>
      {losses.length > 0 && (
        <div className="cc-expand grid">
          <div className="min-h-0 overflow-hidden">
            <div className="rounded-md border border-danger bg-danger-bg px-2.5 py-2 text-ink" data-testid="delete-losses">
              <p>Archiving it drops these:</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {losses.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}
      <p data-testid="delete-trash-note">
        Chat history and attachments stay in Centralu’s session archive, out of the sidebar, search and the agents’ reach.{' '}
        <span className="text-ink">Settings → Archive</span> reads it or deletes it for good.
      </p>
      {deletesFile &&
        (deleteExternal ? (
          <p className="rounded-md border border-danger bg-danger-bg px-2.5 py-2 text-ink" data-testid="delete-external-warning">
            When it is deleted for good, <span className="text-danger">the conversation file in {toolLabel} is deleted too</span>{' '}
            and cannot be pulled back, unless another session still needs it.
          </p>
        ) : (
          <p data-testid="delete-notice">
            The conversation stays in {toolLabel} — you can pull it back from{' '}
            <span className="text-ink">+ → Past conversations</span>.
          </p>
        ))}
      {deletesFile && (
        <CheckRow danger checked={deleteExternal} onChange={setDeleteExternal} testId="delete-external-toggle">
          Delete the {toolLabel} conversation file too, when deleted for good
        </CheckRow>
      )}

      {wt && (
        <div className="space-y-1 rounded-md border border-line bg-surface-raised px-2.5 py-2" data-testid="delete-worktree">
          <p>
            This session ran in a worktree — <span className="font-mono text-ink">{wt.branch}</span>
          </p>
          {wt.stays ? (
            <p data-testid="worktree-stays">The worktree stays: {wt.stays}.</p>
          ) : (
            <>
              {lost.map((line) => (
                <p key={line} className={deleteWorktree ? 'text-danger' : 'text-ink'} data-testid="worktree-lost">
                  {line}
                </p>
              ))}
              <CheckRow checked={deleteWorktree} onChange={setDeleteWorktree} hint={wt.path} testId="delete-worktree-toggle">
                Delete the worktree too
              </CheckRow>
            </>
          )}
        </div>
      )}
    </Dialog>
  )
}
