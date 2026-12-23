import type { ExternalApps } from '../runtime/runtime.js'

export function onExternalAppListChanged(apps: ExternalApps, emit: () => void): () => void {
  let seen = JSON.stringify(apps.list())
  return apps.onAppsChanged(() => {
    const now = JSON.stringify(apps.list())
    if (now === seen) return
    seen = now
    emit()
  })
}
