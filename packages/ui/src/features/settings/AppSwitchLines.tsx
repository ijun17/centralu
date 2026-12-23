import { Switch } from '../../components/Switch.jsx'
import { useStore } from '../../store/store.js'
import type { ExternalCatalogApp } from '../../store/app-catalog.js'
import { useMachineName } from '../../store/selectors.js'

export function RunsHereLine({ app }: { app: ExternalCatalogApp }) {
  const machineName = useMachineName(app.info.machine)
  const { projectId, appId } = app
  if (projectId === null) return null
  const where = machineName ? `on ${machineName}` : 'on this computer'
  return (
    <label
      className="flex cursor-pointer items-center gap-2 text-xs text-ink-muted"
      title={`For a copy of an add-on that another computer runs for this project. Turned off, it does not start ${where} and no session ${machineName ? 'there' : 'here'} can use it.`}
      data-testid="external-app-runs-here"
    >
      <Switch checked={app.info.off !== true} onChange={(e) => void useStore.getState().setAppOff(projectId, appId, !e.target.checked)} />
      <span>{`Runs ${where}`}</span>
    </label>
  )
}
