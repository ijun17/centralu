import { useRef, useState } from 'react'
import type { SessionSummary } from '@cc/core'
import { DotsIcon } from '../../components/icons.jsx'
import { MenuItem, thenClose } from '../../components/Menu.jsx'
import { useStore } from '../../store/store.js'
import { RowMenu } from '../sidebar/menus/RowMenu.jsx'
import { AssistantDialogs, type AssistantAsk } from '../assistant/AssistantDialogs.jsx'
import { AskedByRow } from './chat-rows/delegation.jsx'
import { IconButton } from '../../components/IconButton.jsx'

export function SessionHeaderMenu({ session }: { session: SessionSummary }) {
  const [open, setOpen] = useState(false)
  const [ask, setAsk] = useState<AssistantAsk | null>(null)
  const assistant = useStore((s) => s.assistantId === session.id)
  const anchor = useRef<HTMLSpanElement>(null)
  if (!session.askedBy && !assistant) return null
  const pick = thenClose(() => setOpen(false))
  return (
    <span ref={anchor} className="flex shrink-0 items-center">
      <IconButton label={`Actions for ${session.name}`} onClick={() => setOpen((o) => !o)} testId="session-more" haspopup="menu" expanded={open} lit={open} align="right">
        <DotsIcon />
      </IconButton>
      <RowMenu open={open} anchorEl={anchor.current} testId="session-more-menu" onClose={() => setOpen(false)} className="w-64">
        {session.askedBy && <AskedByRow callerId={session.askedBy} projectId={session.projectId ?? null} onDone={() => setOpen(false)} />}
        {assistant && (
          <>
            <MenuItem label="Hand off the Assistant…" onClick={pick(() => setAsk('handoff'))} testId="assistant-handoff" />
            <MenuItem label="Reset the Assistant…" onClick={pick(() => setAsk('reset'))} testId="assistant-reset" />
          </>
        )}
      </RowMenu>
      {ask && <AssistantDialogs session={session} ask={ask} onDone={() => setAsk(null)} />}
    </span>
  )
}
