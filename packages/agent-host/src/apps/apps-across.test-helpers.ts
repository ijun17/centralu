import { storePermissionBook } from './app-permission-book.js'
import { storeRunLedger } from './app-run-ledger.js'
import { ExternalApps } from './external/runtime.js'
import type { Store } from '../dev-services/store.js'
import { UsedIn } from '../addons/used-in/used-in.test-helpers.js'
import type { Host } from '../wire-host.js'
import { plantAttachApp, type PlantKit } from './session-apps.test-helpers.js'
import { LinkedApps } from './linked-apps.js'
import { cleanups, folder } from '../links/links-world.test-helpers.js'

export function hostApps(store: Store, mgr: Host) {
  const dataRoot = folder()
  const logs = folder()
  const usedIn = new UsedIn(store.settings)
  const rt = new ExternalApps({
    projects: () => store.projects.projectRoots(),
    dataRoot,
    reservedIds: ['control'],
    runs: storeRunLedger(store),
    permissions: storePermissionBook(store),
    usedIn,
    timing: { idleMs: 60_000, graceMs: 500, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
  })
  rt.refresh()
  const linked = new LinkedApps({ lookupMs: 2_000, chunkMs: 1_000 })
  mgr.apps.attachRuntime(rt, { linked })
  cleanups.push(() => rt.dispose())
  const projectName = (id: string) => store.projects.listProjects().find((p) => p.id === id)?.name ?? id
  const gates = new Map<string, { open(): void }>()
  return {
    rt,
    usedIn,
    linked,
    projectName,
    plant(kit: PlantKit, projectId: string, id: string, o: { root?: boolean } = {}) {
      const path = store.projects.listProjects().find((p) => p.id === projectId)!.path
      gates.set(id, plantAttachApp(kit, path, id, logs, o))
      rt.refresh()
    },
    open: (id: string) => gates.get(id)?.open(),
  }
}
