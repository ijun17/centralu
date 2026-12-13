import type { ProjectInfo } from '@cc/protocol/client'
import { MenuDivider, MenuItem, thenClose } from '../../../components/Menu.jsx'
import { RowMenu } from './RowMenu.jsx'
import { ReconnectRow } from './ReconnectRow.jsx'

export function ProjectMenu({
  open,
  project,
  anchorEl,
  onClose,
  onNewSession,
  onOpenApp,
  onToggleTrust,
  trustListsApps,
  onOpenInVsCode,
  onDelete,
}: {
  open: boolean
  project: ProjectInfo
  anchorEl: HTMLElement | null
  onClose: () => void
  onNewSession: () => void
  onOpenApp?: () => void
  onToggleTrust: () => void
  trustListsApps?: boolean
  onOpenInVsCode?: () => void
  onDelete: () => void
}) {
  const pick = thenClose(onClose)
  return (
    <RowMenu open={open} anchorEl={anchorEl} testId={`project-menu-open-${project.name}`} onClose={onClose}>
      {project.machine && <ReconnectRow machine={project.machine} projectName={project.name} anchorEl={anchorEl} onClose={onClose} />}
      <MenuItem label="New session" onClick={pick(onNewSession)} testId={`new-session-${project.name}`} />
      {onOpenApp && <MenuItem label="Open as app" onClick={pick(onOpenApp)} testId={`open-app-${project.name}`} />}
      {onOpenInVsCode && (
        <MenuItem
          label="Open in VS Code"
          onClick={pick(onOpenInVsCode)}
          testId={`open-vscode-${project.name}`}
        />
      )}
      <MenuItem
        label={project.trusted ? 'Stop trusting this project' : trustListsApps ? 'Trust this project…' : 'Trust this project'}
        onClick={pick(onToggleTrust)}
        testId={`toggle-trust-${project.name}`}
      />
      <MenuDivider />
      <MenuItem
        label="Delete project…"
        onClick={pick(onDelete)}
        testId={`delete-project-${project.name}`}
        danger
      />
    </RowMenu>
  )
}
