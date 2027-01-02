import { useMemo, useState } from 'react'
import { isAway } from '@cc/core'
import { groupProjectAppSessions } from '../tree.js'
import { rootAppOf, useStore } from '../../../store/store.js'
import { NewSessionDialog } from '../../project/NewSessionDialog.jsx'
import { DeleteProjectDialog } from '../../project/DeleteProjectDialog.jsx'
import { useIsProjectOpen, useSidebarSessionsOf } from '../../../store/selectors.js'
import { useProjectApps } from '../../../store/app-catalog.js'
import { PROJECT_MIME, moveTo } from '../../../app/reorder.js'
import { useDropLine, dropLine } from '../dragDrop.js'
import { GROUP_END } from '../layout.js'
import { Fold } from '../../../components/Fold.jsx'
import { TrustAsk } from './TrustAsk.jsx'
import { FolderMissing } from '../../project/FolderMissing.jsx'
import { AppRows } from '../apps/AppRows.jsx'
import { useRowsUi } from '../rows/rowsUi.js'
import { PendingSessionRow } from '../rows/PendingSessionRow.jsx'
import { ProjectHeader } from './ProjectHeader.jsx'
import { PlacesHeader } from './PlacesHeader.jsx'
import { blockProjectOf } from '../../../store/names.js'
import { ProjectSessionList } from './ProjectSessionList.jsx'
import { ProjectSessionDialogs } from './ProjectSessionDialogs.jsx'

export function ProjectBlock({ projectId }: { projectId: string }) {
  const project = useStore((s) => blockProjectOf(s.projects, projectId))
  const places = useStore((s) => !s.projects[projectId])
  const sessions = useSidebarSessionsOf(projectId)
  const starting = useStore((s) => s.startingSessions[projectId])
  const newSessionOpen = useStore((s) => s.newSessionFor === projectId)
  const openNewSession = useStore((s) => s.openNewSession)
  const { rows, dialogs } = useRowsUi()
  const reorderProjects = useStore((s) => s.reorderProjects)
  const open = useIsProjectOpen(projectId)
  const askingTrust = useStore((s) => s.trustAsk === projectId)
  const apps = useProjectApps(projectId)
  const root = useStore((s) => rootAppOf(s, projectId))
  const rootApp = apps.find((a) => a.info === root)
  const projectApps = useMemo(() => apps.filter((a) => a.info !== root), [apps, root])
  const groupedSessions = useMemo(() => groupProjectAppSessions(sessions, projectApps.map((app) => app.appId), projectId), [sessions, projectApps, projectId])
  const rowOnScreen = useStore((s) =>
    s.view === 'app' ? projectApps.some((a) => a.projectId === s.focusedApp?.projectId && a.appId === s.focusedApp.appId) : sessions.some((x) => x.id === s.focusedSessionId),
  )
  const [deleting, setDeleting] = useState(false)
  const folded = useStore((s) => s.foldedProjects.includes(projectId))
  const workspaceReady = useStore((s) => s.workspaceReady)
  const toggleFold = () => useStore.getState().toggleProjectFold(projectId)
  const away = useStore((s) => isAway(project, s.machines))

  const drop = useDropLine(PROJECT_MIME, (draggedId, before) => {
    const ids = Object.keys(useStore.getState().projects)
    void reorderProjects(moveTo(ids, draggedId, projectId, before))
  })

  if (!project) return null
  const onScreen = open && (folded || !rowOnScreen)

  return (
    <project-block
      project={project.name}
      folded={folded}
      selected={open}
      away={away}
      className={`relative block ${away ? 'opacity-60' : ''} ${dropLine(drop.edge)}`}
      data-testid={`project-${project.name}`}
      data-machine={project.machine ?? undefined}
      {...(places ? {} : drop.handlers)}
    >
      {places ? (
        <PlacesHeader project={project} folded={folded} away={away} onScreen={onScreen} onToggleFold={toggleFold} sessions={sessions} />
      ) : (
        <ProjectHeader
          project={project}
          projectId={projectId}
          folded={folded}
          away={away}
          onScreen={onScreen}
          onToggleFold={toggleFold}
          sessions={sessions}
          rootApp={rootApp}
          appCount={apps.length}
          setDeleting={setDeleting}
        />
      )}

      <FolderMissing projectId={projectId} className={`mx-2 pt-1 ${GROUP_END}`} />
      {askingTrust && <TrustAsk project={project} />}

      <Fold open={!folded} quick instant={!workspaceReady} testId={`project-rows-${project.name}`}>
        <project-rows className={`block ${sessions.length > 0 || !!starting?.tool || projectApps.length > 0 ? GROUP_END : ''}`}>
          <project-sessions className="block">
            <ProjectSessionList
              projectId={projectId}
              project={project.name}
              sessions={sessions}
              groupedSessions={groupedSessions}
              {...rows}
            />
            <PendingSessionRow projectId={projectId} sessions={sessions} />
          </project-sessions>
          <project-apps className="block">
            <AppRows apps={projectApps} project={project.name} sessionsByApp={groupedSessions.byApp} testId={`project-apps-${project.name}`} />
          </project-apps>
        </project-rows>
      </Fold>

      {newSessionOpen && <NewSessionDialog projectId={projectId} onClose={() => openNewSession(null)} />}
      {deleting && <DeleteProjectDialog project={project} onClose={() => setDeleting(false)} />}

      <ProjectSessionDialogs
        defaultTool={project.defaultTool ?? ''}
        sessions={sessions}
        {...dialogs}
      />
    </project-block>
  )
}
