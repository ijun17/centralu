import { useRef, useState } from 'react'
import type { SessionSummary } from '@cc/core'
import { DotsIcon } from '../../components/icons.jsx'
import { MenuItem, thenClose } from '../../components/Menu.jsx'
import { useStore } from '../../store/store.js'
import { RowMenu } from '../sidebar/menus/RowMenu.jsx'
import { AssistantDialogs, type AssistantAsk } from '../assistant/AssistantDialogs.jsx'
import { AskedByRow } from './chat-rows/delegation.jsx'

/**
 * The header's ⋯ menu (owner, 2026-11-12, #2213): what a session's header has to offer that is not worth a badge on every
 * session. The way back to the session that asked for this one (#371), and the Assistant's handoff and reset (#2783,
 * #2784). Drawn only when it has a row, so a session nobody asked has no empty menu.
 *
 * A plain button, not an IconButton, as the project's own ⋯ is: pressing it opens a named menu right there, so a hover tooltip
 * would be noise left overlapping the open menu. The screen-reader name stays.
 */
export function SessionHeaderMenu({ session }: { session: SessionSummary }) {
  const [open, setOpen] = useState(false)
  const [ask, setAsk] = useState<AssistantAsk | null>(null)
  const assistant = useStore((s) => s.assistantId === session.id)
  const anchor = useRef<HTMLSpanElement>(null)
  if (!session.askedBy && !assistant) return null
  const pick = thenClose(() => setOpen(false))
  return (
    <span ref={anchor} className="flex shrink-0 items-center">
      <button
        type="button"
        aria-label={`Actions for ${session.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        data-testid="session-more"
        className={`flex items-center justify-center rounded-md p-1 transition-colors hover:bg-surface-hover/60 hover:text-ink ${open ? 'text-ink' : 'text-ink-faint'}`}
      >
        <DotsIcon />
      </button>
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
