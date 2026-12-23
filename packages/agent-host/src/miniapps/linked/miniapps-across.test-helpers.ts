import { storeRunLedger } from '../miniapp-run-ledger.js'
import { Miniapps } from '../runtime/runtime.js'
import type { Store } from '../../dev-services/store.js'
import { UsedIn } from '../used-in/used-in.test-helpers.js'
import type { Host } from '../../wire-host.js'
import { plantAttachMiniapp, type PlantKit } from '../reach/session-miniapps.test-helpers.js'
import { LinkedMiniapps } from './linked-miniapps.js'
import { cleanups, folder } from '../../links/links-world.test-helpers.js'

export function hostMiniapps(store: Store, mgr: Host) {
  const dataRoot = folder()
  const logs = folder()
  const usedIn = new UsedIn(store.settings)
  const rt = new Miniapps({
    projects: () => store.projects.projectRoots(),
    dataRoot,
    reservedIds: ['control'],
    runs: storeRunLedger(store),
    usedIn,
    timing: { idleMs: 60_000, graceMs: 500, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
  })
  rt.refresh()
  const linked = new LinkedMiniapps({ lookupMs: 2_000, chunkMs: 1_000 })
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
      gates.set(id, plantAttachMiniapp(kit, path, id, logs, o))
      rt.refresh()
    },
    open: (id: string) => gates.get(id)?.open(),
  }
}
