import type { HostCalls } from '../ports/index.js'
import { appKeyOf, sameApp } from '@cc/protocol/client'
import type { AppVersions } from '@cc/protocol/client'
import type { MockClock } from './clock.js'
import type { AppRegistry } from './app-registry.js'
import type { Emit } from './event-bus.js'

export class AppVersionsMock {
  readonly appVersions = new Map<string, AppVersions>()
  readonly restoredVersions: { appId: string; id: string }[] = []
  readonly miniapps: Pick<HostCalls['miniapps'], 'versions' | 'restoreVersion'> = {
    versions: async ({ appId, projectId }) => {
      const v = this.appVersions.get(appKeyOf(projectId, appId))
      return v ? structuredClone(v) : { kind: 'git', repo: true, commits: [] }
    },
    restoreVersion: async ({ appId, projectId, id }) => {
      const v = this.appVersions.get(appKeyOf(projectId, appId))
      const a = this.registry.externalAppList.find((x) => sameApp(x, { appId, projectId }))
      if (!a || v?.kind !== 'snapshots') throw new Error("A project mini app's versions are its git history; restore it with git")
      if (!v.snapshots.some((s) => s.id === id)) throw new Error('That version is no longer kept')
      if (!v.snapshots.some((s) => s.current)) {
        v.snapshots.unshift({ id: `before-restore-${this.restoredVersions.length}`, at: this.clock.now(), files: 4, bytes: 2048, reason: 'before restore', current: false })
      }
      for (const s of v.snapshots) s.current = s.id === id
      this.restoredVersions.push({ appId, id })
      this.emit({ type: 'miniapps_changed' })
      return structuredClone(a)
    },
  }

  constructor(
    private readonly clock: MockClock,
    private readonly emit: Emit,
    private readonly registry: AppRegistry,
  ) {}
}
