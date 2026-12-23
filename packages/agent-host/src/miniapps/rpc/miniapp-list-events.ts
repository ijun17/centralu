import type { Miniapps } from '../runtime/runtime.js'

export function onMiniappListChanged(apps: Miniapps, emit: () => void): () => void {
  let seen = JSON.stringify(apps.list())
  return apps.onAppsChanged(() => {
    const now = JSON.stringify(apps.list())
    if (now === seen) return
    seen = now
    emit()
  })
}
