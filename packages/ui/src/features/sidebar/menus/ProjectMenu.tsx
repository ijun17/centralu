import type { ProjectInfo } from '@cc/protocol/client'
import { MenuDivider, MenuItem, thenClose } from '../../../components/Menu.jsx'
import { useStore } from '../../../store/store.js'
import { RowMenu, type RowMenuAnchor } from './RowMenu.jsx'
import { ReconnectRow } from './ReconnectRow.jsx'

export function ProjectMenu({
  open,
  project,
  anchorEl,
  onClose,
  appCount,
  onDelete,
}: {
  open: boolean
  project: ProjectInfo
  anchorEl: RowMenuAnchor
  onClose: () => void
  appCount: number
  onDelete: () => void
}) {
  const pick = thenClose(onClose)
  const proposalHere = useStore((s) => s.worktreeProposals.some((p) => p.projectId === project.id))
  const act = useStore.getState()
  const trustListsApps = !project.trusted && appCount > 0
  const onNewSession = () => (proposalHere ? act.openNewSession(project.id) : void act.startSessionNow(project.id))
  const onToggleTrust = () => (trustListsApps ? act.askTrust(project.id) : void act.setProjectTrusted(project.id, !project.trusted))
  return (
    <RowMenu open={open} anchorEl={anchorEl} testId={`project-menu-open-${project.name}`} onClose={onClose}>
      {project.machine && <ReconnectRow machine={project.machine} projectName={project.name} anchorEl={anchorEl} onClose={onClose} />}
      <MenuItem label="New session" onClick={pick(onNewSession)} testId={`new-session-${project.name}`} />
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
