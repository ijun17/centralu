import { appKeyOf, sameApp } from '@cc/protocol/client'
import type { AppVersions, ExternalAppInfo } from '@cc/protocol/client'
import type { MockClock } from './clock.js'
import type { AppRegistry } from './app-registry.js'
import type { Emit } from './event-bus.js'

export class AppVersionsMock {
  readonly appVersions = new Map<string, AppVersions>()
  readonly restoredVersions: { appId: string; id: string }[] = []
  readonly apps = {
    versions: async (appId: string, projectId: string | null): Promise<AppVersions> => {
      const v = this.appVersions.get(appKeyOf(projectId, appId))
      if (v) return structuredClone(v)
      return projectId === null ? { kind: 'snapshots', snapshots: [] } : { kind: 'git', repo: true, commits: [] }
    },
    restoreVersion: async (appId: string, projectId: string | null, id: string, machine?: string): Promise<ExternalAppInfo> => {
      if (projectId !== null) throw new Error("A project app's versions are its git history; restore it with git")
      const key = appKeyOf(null, appId)
      const v = this.appVersions.get(key)
      const a = this.registry.externalAppList.find((x) => sameApp(x, { appId, projectId: null, machine }))
      if (!a || !v || v.kind !== 'snapshots' || !v.snapshots.some((s) => s.id === id)) throw new Error('That version is no longer kept')
      if (!v.snapshots.some((s) => s.current)) {
        v.snapshots.unshift({ id: `before-restore-${this.restoredVersions.length}`, at: this.clock.now(), files: 4, bytes: 2048, reason: 'before restore', current: false })
      }
      for (const s of v.snapshots) s.current = s.id === id
      this.restoredVersions.push({ appId, id })
      this.emit({ type: 'external_apps_changed' })
      return structuredClone(a)
    },
  }

  constructor(
    private readonly clock: MockClock,
    private readonly emit: Emit,
    private readonly registry: AppRegistry,
  ) {}
}
