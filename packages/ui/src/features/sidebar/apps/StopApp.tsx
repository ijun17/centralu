import { IconButton } from '../../../components/IconButton.jsx'
import { StopIcon } from '../../../components/icons.jsx'
import type { ExternalCatalogApp } from '../../../store/app-catalog.js'
import { useStore } from '../../../store/store.js'

export const holdsBusy = (app: ExternalCatalogApp): boolean => app.info.status === 'running' && !!app.info.busy

export function StopApp({ app }: { app: ExternalCatalogApp }) {
  if (!holdsBusy(app)) return null
  return (
    <IconButton
      label={`Stop ${app.title}: running ${app.info.busy}. It starts again the next time something needs it`}
      onClick={() => void useStore.getState().stopApp({ key: app.key, appId: app.appId, projectId: app.projectId })}
      testId={`app-stop-${app.key}`}
      align="right"
    >
      <StopIcon />
    </IconButton>
  )
}
