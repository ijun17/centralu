import { Switch } from '../../components/Switch.jsx'
import { useStore } from '../../store/store.js'
import type { ExternalCatalogApp } from '../../store/app-catalog.js'
import { useMachineName } from '../../store/selectors.js'

/**
 * The switch on a project app's row in Settings → Apps (`app_off:` on the host, sessions/app-access.ts `readAppOff`): whether
 * the app runs on its computer (#1938, docs/plans/remote-hub.md §13.7), on by default. Every checkout registers the
 * repository's apps, so a second computer runs a copy; off, it never starts there. Nothing infers that two checkouts are
 * one project, so the person says it per app, root apps too. It reads "on" only while the app runs there; a linked
 * machine's app is turned off on that machine, so the line names it. A user-folder app has none.
 */
export function RunsHereLine({ app }: { app: ExternalCatalogApp }) {
  const machineName = useMachineName(app.info.machine)
  const { projectId, appId } = app
  if (projectId === null) return null
  const where = machineName ? `on ${machineName}` : 'on this computer'
  return (
    <label
      className="flex cursor-pointer items-center gap-2 text-xs text-ink-muted"
      title={`For a copy of an app that another computer runs for this project. Turned off, it does not start ${where} and no session ${machineName ? 'there' : 'here'} can use it.`}
      data-testid="external-app-runs-here"
    >
      <Switch checked={app.info.off !== true} onChange={(e) => void useStore.getState().setAppOff(projectId, appId, !e.target.checked)} />
      <span>{`Runs ${where}`}</span>
    </label>
  )
}
