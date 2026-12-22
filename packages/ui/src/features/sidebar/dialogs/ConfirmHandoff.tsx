import { useState } from 'react'
import type { ToolName } from '@cc/protocol/client'
import { useDeletesConversationFile, useRunsTool, useToolMeta, useTools } from '../../../store/selectors.js'
import { Modal } from '../../../components/Modal.jsx'
import { Badge } from '../../../components/Badge.jsx'
import { Button } from '../../../components/Button.jsx'
import { Segmented } from '../../../components/Segmented.jsx'

export function ConfirmHandoff({
  name,
  tool,
  toolStuck,
  backgroundTasks,
  working,
  assistant = false,
  onConfirm,
  onCancel,
}: {
  name: string
  tool: ToolName
  assistant?: boolean
  toolStuck: boolean
  backgroundTasks: number
  working: boolean
  onConfirm: (tool: ToolName, deleteOld: boolean) => void
  onCancel: () => void
}) {
  const tools = useTools()
  const otherTool = tools.find((t) => t.name !== tool)?.name ?? tool
  const runs = useRunsTool(tool)
  const [heirTool, setHeirTool] = useState<ToolName>(toolStuck || !runs ? otherTool : tool)
  const picked = heirOf(tools, heirTool, tool)
  const [deleteOld, setDeleteOld] = useState(true)
  const deletesFile = useDeletesConversationFile(tool)
  const toolLabel = useToolMeta(tool).label
  return (
    <Modal onClose={onCancel} testId="confirm-handoff">
      <div className="w-[400px] max-w-[calc(90vw/var(--text-zoom))] rounded-lg border border-line bg-surface-side p-4 shadow-(--shadow-modal)">
        <p className="text-md text-ink">{assistant ? 'Hand off the Assistant to a fresh one?' : 'Hand off to a fresh session?'}</p>
        <p className="mt-1.5 truncate text-sm text-ink-muted">{name}</p>

        <Badge as="p" className="mt-3">
          Handoff note
        </Badge>
        <p className="mt-1 text-xs leading-body text-ink-muted" data-testid="handoff-note-source">
          The app builds the note from its stored conversation — this session is not asked, so its drift cannot leak into the note.
        </p>

        <Badge as="p" className="mt-3">
          Hand off to
        </Badge>
        <Segmented
          label="Hand off to"
          layout="wrap"
          value={picked ?? heirTool}
          onChange={setHeirTool}
          className="mt-1"
          options={tools.map((t) => ({
            value: t.name,
            label: t.label,
            testId: `handoff-tool-${t.name}`,
          }))}
        />

        {deleteOld ? (
          <p
            className="mt-3 rounded-md border border-line bg-surface-raised px-2.5 py-2 text-xs leading-body text-ink"
            data-testid="handoff-warning"
          >
            {deletesFile ? (
              <>
                When the new session is ready, this session is archived — and{' '}
                <span className="text-danger">deleting it for good there deletes the {toolLabel} conversation file
                too</span>. Until then, Settings → Archive reads it.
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
        <label
          hidden={assistant}
          className={`mt-2 flex cursor-pointer items-start gap-2 text-xs ${
            'text-ink-muted hover:text-ink'
          }`}
          data-testid="handoff-delete-toggle"
        >
          <input
            type="checkbox"
            className="mt-0.5 accent-ink-muted"
            checked={deleteOld}
            onChange={(e) => setDeleteOld(e.target.checked)}
          />
          <span>Archive this session after the handoff</span>
        </label>

        <div className="mt-4 flex justify-end gap-2">
          <button className="rounded-md px-2 py-1 text-sm text-ink-faint hover:text-ink" onClick={onCancel}>
            Cancel
          </button>
          <Button
            variant="primary"
            disabled={!picked}
            onClick={() => picked && onConfirm(picked, deleteOld)}
            data-testid="confirm-handoff-yes"
          >
            Hand off
          </Button>
        </div>
      </div>
    </Modal>
  )
}

export function heirOf(tools: readonly { name: ToolName }[], pick: ToolName, from: ToolName): ToolName | null {
  return tools.find((t) => t.name === pick)?.name ?? tools.find((t) => t.name !== from)?.name ?? tools[0]?.name ?? null
}

export function KeepNote({ backgroundTasks }: { backgroundTasks: number }) {
  return (
    <div className="mt-3 text-xs leading-body text-ink-muted" data-testid="handoff-keep-note">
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
