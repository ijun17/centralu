import { useState } from 'react'
import { backgroundCount, cardOrTurn, toolStuck, type SessionSummary } from '@cc/core'
import type { ToolName } from '@cc/protocol/client'
import { useLoad } from '../../../app/useLoad.js'
import { useStore } from '../../../store/store.js'
import { usableChoice } from '../../../store/usableChoice.js'
import { useDeletesConversationFile, useRunsTool, useToolMeta, useTools } from '../../../store/selectors.js'
import { Badge } from '../../../components/Badge.jsx'
import { Button } from '../../../components/Button.jsx'
import { CheckRow } from '../../../components/CheckRow.jsx'
import { Dialog } from '../../../components/Dialog.jsx'
import { Segmented } from '../../../components/Segmented.jsx'

export function ConfirmHandoff({
  session,
  assistant = false,
  onConfirm,
  onCancel,
}: {
  session: SessionSummary
  assistant?: boolean
  onConfirm: (tool: ToolName, deleteOld: boolean) => void
  onCancel: () => void
}) {
  const { name, tool } = session
  const backgroundTasks = backgroundCount(session.backgroundTasks ?? [])
  const working = cardOrTurn(session) !== null
  const tools = useTools()
  const own = useOwnHeir(session)
  const projectTool = useStore((s) => (session.projectId ? s.projects[session.projectId]?.defaultTool : null))
  const platform = useStore((s) => s.platform)
  const found = useLoad(() => platform?.agents.detect({ machine: session.machine ?? null }) ?? null, [platform, session.machine]).data
  const [picked, setPicked] = useState<ToolName | null>(null)
  const able = found && usableChoice(found.filter((t) => own || t.name !== tool), own, projectTool)
  if (!picked && able) setPicked(able)
  const heir = picked ?? (found ? able : own)
  const [deleteOld, setDeleteOld] = useState(true)
  const deletesFile = useDeletesConversationFile(tool)
  const toolLabel = useToolMeta(tool).label
  return (
    <Dialog
      title={assistant ? 'Hand off the Assistant to a fresh one?' : 'Hand off to a fresh session?'}
      onClose={onCancel}
      action={
        <Button variant="primary" disabled={!heir} onClick={() => heir && onConfirm(heir, deleteOld)} data-testid="confirm-handoff-yes">
          Hand off
        </Button>
      }
      testId="confirm-handoff"
    >
      <p className="truncate text-sm">{name}</p>
      <div>
        <Badge as="p">Handoff note</Badge>
        <p className="mt-1" data-testid="handoff-note-source">
          Centralu builds the note from its stored conversation — this session is not asked, so its drift cannot leak into the note.
        </p>
      </div>
      <div>
        <Badge as="p">Hand off to</Badge>
        <Segmented
          label="Hand off to"
          layout="wrap"
          value={heir}
          onChange={setPicked}
          className="mt-1"
          options={tools.map((t) => ({
            value: t.name,
            label: t.label,
            testId: `handoff-tool-${t.name}`,
          }))}
        />
      </div>

      {deleteOld ? (
        <p className="rounded-md border border-line bg-surface-raised px-2.5 py-2 text-ink" data-testid="handoff-warning">
          {deletesFile ? (
            <>
              When the new session is ready, this session is archived — and{' '}
              <span className="text-danger">deleting it for good there deletes the {toolLabel} conversation file
              too</span>, unless another session still needs it. Until then, Settings → Archive reads it.
            </>
          ) : (
            'When the new session is ready, this session is archived. Until it is deleted for good there, Settings → Archive reads it.'
          )}
          {(working || backgroundTasks > 0) && (
            <span className="mt-1 block text-ink-signal" data-testid="handoff-stops-note">
              {working ? 'It is working now: the note holds what is stored so far, and archiving ends its turn' : 'Archiving stops it'}
              {backgroundTasks > 0 ? `${working ? ', and' : ' and'} its ${backgroundTasks} background task${backgroundTasks === 1 ? '' : 's'}` : ''}.
            </span>
          )}
        </p>
      ) : (
        <KeepNote backgroundTasks={backgroundTasks} />
      )}
      {!assistant && (
        <CheckRow checked={deleteOld} onChange={setDeleteOld} testId="handoff-delete-toggle">
          Archive this session after the handoff
        </CheckRow>
      )}
    </Dialog>
  )
}

export function useOwnHeir(session: SessionSummary): ToolName | null {
  const runs = useRunsTool(session.tool)
  return runs && !toolStuck(session) ? session.tool : null
}

export function KeepNote({ backgroundTasks }: { backgroundTasks: number }) {
  return (
    <div data-testid="handoff-keep-note">
      <p>This session stays — the new one starts from the note alongside it.</p>
      {backgroundTasks > 0 && (
        <p className="mt-1 text-ink-signal" data-testid="handoff-background-note">
          It still has {backgroundTasks} background task{backgroundTasks === 1 ? '' : 's'} running; when{' '}
          {backgroundTasks === 1 ? 'it ends' : 'one ends'}, this session wakes for a turn.
        </p>
      )}
    </div>
  )
}
