import type { ExternalApps } from '../runtime/runtime.js'
import type { ViewSource } from './view-host.js'

export function runtimeViewSource(apps: ExternalApps): ViewSource {
  return {
    readResource: (app, uri) => apps.readResource(app, uri),
    originMode: (app) => apps.viewOrigin(app),
    retain: (app) => apps.retainView(app),
    exists: (app) => apps.exists(app),
    onAppsChanged: (listener) => apps.onAppsChanged(listener),
  }
}
