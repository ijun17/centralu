import type { AppRef, CapabilityBook } from './external/runtime.js'
import type { Store } from '../dev-services/store.js'
import { appKeyOf } from '@cc/protocol'

export function storePermissionBook(store: Store): CapabilityBook {
  const key = (app: AppRef) => appKeyOf(app.projectId, app.appId)
  return {
    get: (app, capability) => store.permissions.getAppPermission(key(app), capability),
    forget: (app, capability) => store.permissions.forgetAppPermission(key(app), capability),
    list: (app) => store.permissions.listAppPermissions(key(app)),
  }
}
