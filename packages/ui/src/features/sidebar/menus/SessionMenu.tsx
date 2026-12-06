import type { SessionSummary } from '@cc/core'
import { MenuDivider, thenClose } from '../../../components/menu.jsx'
import { RowMenu } from './RowMenu.jsx'
import { ActionRow } from './ActionRow.jsx'

/** The action menu on a session row: labeled, with Delete below a divider, for the project menu's reasons */
export function SessionMenu({
  session,
  anchorEl,
  onClose,
  onRename,
  onStar,
  onHandoff,
  onDelete,
}: {
  session: SessionSummary
  anchorEl: HTMLElement | null
  onClose: () => void
  onRename: () => void
  /** Puts the person's star on, or takes it off (#2633) */
  onStar: () => void
  onHandoff: () => void
  onDelete: () => void
}) {
  const pick = thenClose(onClose)
  return (
    <RowMenu anchorEl={anchorEl} testId={`session-menu-open-${session.id}`} onClose={onClose}>
      <ActionRow label={session.starred ? 'Unstar' : 'Star'} onClick={pick(onStar)} testId={`star-session-${session.id}`} />
      <ActionRow label="Rename" onClick={pick(onRename)} testId={`rename-session-${session.id}`} />
      {/* A worktree session cannot do this yet — the worktree's lifetime is tied to the session */}
      {!session.worktree && (
        <ActionRow
          label="Hand off to a fresh session…"
          onClick={pick(onHandoff)}
          testId={`handoff-session-${session.id}`}
        />
      )}
      <MenuDivider />
      <ActionRow
        // The dots mean a question comes first: the confirm dialog, for every session (#1589)
        label="Archive session…"
        onClick={pick(onDelete)}
        testId={`delete-session-${session.id}`}
        // A starred session is kept until its star is off (#2633)
        disabled={session.starred}
        title={session.starred ? 'Unstar it to archive it' : undefined}
        danger
      />
    </RowMenu>
  )
}
