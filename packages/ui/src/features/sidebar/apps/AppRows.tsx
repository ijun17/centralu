import type { SessionSummary } from '@cc/core'
import { appGroupKey } from '../../../store/foldGroups.js'
import type { ExternalCatalogApp } from '../../../store/app-catalog.js'
import { useGroupFold } from '../rows/groupFold.js'
import { AppRow } from './AppRow.jsx'
import { ProjectAppSessions } from './ProjectAppSessions.jsx'

export function AppRows({ apps, sessionsByApp, testId }: { apps: ExternalCatalogApp[]; sessionsByApp: Map<string, SessionSummary[]>; testId: string }) {
  if (apps.length === 0) return null
  return (
    <ul data-testid={testId}>
      {apps.map((a) => (
        <AppGroup key={a.key} app={a} sessions={sessionsByApp.get(a.appId) ?? []} />
      ))}
    </ul>
  )
}

function AppGroup({ app, sessions }: { app: ExternalCatalogApp; sessions: SessionSummary[] }) {
  const [folded, setFolded] = useGroupFold(appGroupKey(app.key))
  return (
    <>
      <AppRow app={app} sessions={sessions} folded={folded} onFold={setFolded} />
      <ProjectAppSessions sessions={sessions} projectId={app.projectId} folded={folded} />
    </>
  )
}
