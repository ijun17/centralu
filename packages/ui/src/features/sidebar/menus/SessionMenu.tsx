import type { SessionSummary } from '@cc/core'
import { MenuDivider, MenuItem, thenClose } from '../../../components/Menu.jsx'
import { RowMenu, type RowMenuAnchor } from '../../../components/RowMenu.jsx'

export function SessionMenu({
  open,
  session,
  anchorEl,
  onClose,
  onRename,
  onStar,
  onHandoff,
  onDelete,
}: {
  open: boolean
  session: SessionSummary
  anchorEl: RowMenuAnchor
  onClose: () => void
  onRename: () => void
  onStar: () => void
  onHandoff: () => void
  onDelete: () => void
}) {
  const pick = thenClose(onClose)
  return (
    <RowMenu open={open} anchorEl={anchorEl} testId={`session-menu-open-${session.id}`} onClose={onClose}>
      <session-menu className="block" session={session.id}>
        <MenuItem label={session.starred ? 'Unstar' : 'Star'} onClick={pick(onStar)} testId={`star-session-${session.id}`} />
        <MenuItem label="Rename" onClick={pick(onRename)} testId={`rename-session-${session.id}`} />
        <MenuItem label="Hand off to a fresh session…" onClick={pick(onHandoff)} testId={`handoff-session-${session.id}`} />
        <MenuDivider />
        <MenuItem
          label="Archive session…"
          onClick={pick(onDelete)}
          testId={`delete-session-${session.id}`}
          disabled={session.starred}
          title={session.starred ? 'Unstar it to archive it' : undefined}
          danger
        />
      </session-menu>
    </RowMenu>
  )
}
