import { useStore } from '../../../store/store.js'
import { useProjectApps } from '../../../store/app-catalog.js'
import { blockProjectOf } from '../../../store/names.js'
import type { ProjectInfo } from '@cc/protocol/client'
import { DeleteProjectDialog } from '../../project/DeleteProjectDialog.jsx'
import { NewSessionDialog } from '../../project/NewSessionDialog.jsx'
import { ProjectMenu } from '../menus/ProjectMenu.jsx'
import { SessionMenu } from '../menus/SessionMenu.jsx'
import { ProjectSessionDialogs } from '../project/ProjectSessionDialogs.jsx'
import { TrustAsk } from '../project/TrustAsk.jsx'
import { hold, startRenaming, useHeldUi, useLetGoAtTheEnd, useLetGoWithoutARow, type HeldMenu } from './held.js'

const closeMenu = () => hold({ menu: null })

export function AskedAboveTheLayout() {
  const project = useStore((s) => (s.trustAsk ? s.projects[s.trustAsk] : undefined))
  return project ? <TrustAsk project={project} /> : null
}

export function HeldMenus() {
  useLetGoAtTheEnd()
  useLetGoWithoutARow()
  const menu = useHeldUi((h) => h.menu)
  const deleting = useHeldUi((h) => h.deleting)
  const asked = useHeldUi((h) => h.confirming ?? h.handingOff)
  const confirming = useHeldUi((h) => h.confirming)
  const handingOff = useHeldUi((h) => h.handingOff)
  const newSessionFor = useStore((s) => s.newSessionFor)
  const project = useStore((s) => blockProjectOf(s.projects, deleting ?? (menu?.of === 'project' ? menu.id : '')))
  const session = useStore((s) => s.sessions[asked ?? (menu?.of === 'session' ? menu.id : '')])
  return (
    <>
      {menu?.of === 'project' && project && <ProjectActions menu={menu} project={project} />}
      {menu?.of === 'session' && session && (
        <SessionMenu
          open
          session={session}
          anchorEl={menu.anchor}
          onClose={closeMenu}
          onRename={() => startRenaming(session.id, menu.row)}
          onStar={() => void useStore.getState().setStarred(session.id, !session.starred)}
          onHandoff={() => hold({ handingOff: session.id })}
          onDelete={() => hold({ confirming: session.id })}
        />
      )}
      {session && (
        <ProjectSessionDialogs
          defaultTool={session.tool}
          sessions={[session]}
          confirming={confirming}
          setConfirming={(id) => hold({ confirming: id })}
          handingOff={handingOff}
          setHandingOff={(id) => hold({ handingOff: id })}
        />
      )}
      {deleting && project && <DeleteProjectDialog project={project} onClose={() => hold({ deleting: null })} />}
      {newSessionFor && <NewSessionDialog projectId={newSessionFor} onClose={() => useStore.getState().openNewSession(null)} />}
    </>
  )
}

function ProjectActions({ menu, project }: { menu: HeldMenu; project: ProjectInfo }) {
  const apps = useProjectApps(project.id).length
  return <ProjectMenu open project={project} appCount={apps} anchorEl={menu.anchor} onClose={closeMenu} onDelete={() => hold({ deleting: project.id })} />
}
