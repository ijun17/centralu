import { appKeyOf, noSuchAppText, sameApp } from '@cc/protocol/client'
import type { AppPermission, AppUsage } from '@cc/protocol/client'
import type { AppRegistry } from './app-registry.js'
import type { Emit } from './event-bus.js'

/** What a person decides about an app: remembered permissions, usage, sharing and secrets (M4 D, E) */
export class AppSettingsMock {
  readonly secretWrites: { appId: string; projectId: string | null; name: string; value: string | null }[] = []
  readonly sharedWrites: { appId: string; projectId: string; shared: boolean }[] = []
  readonly appPermissions = new Map<string, AppPermission[]>()
  readonly appUsage = new Map<string, AppUsage>()
  readonly forgottenPermissions: { appId: string; projectId: string | null; capability: string }[] = []
  readonly apps = {
    permissions: async (appId: string, projectId: string | null): Promise<AppPermission[]> =>
      structuredClone(this.appPermissions.get(appKeyOf(projectId, appId)) ?? []),
    forgetPermission: async (appId: string, projectId: string | null, capability: string) => {
      const key = appKeyOf(projectId, appId)
      this.appPermissions.set(key, (this.appPermissions.get(key) ?? []).filter((p) => p.capability !== capability))
      this.forgottenPermissions.push({ appId, projectId, capability })
    },
    // Absent is 0, as on the host
    usage: async (appId: string, projectId: string | null): Promise<AppUsage> =>
      structuredClone(
        this.appUsage.get(appKeyOf(projectId, appId)) ?? {
          day: { runs: 0, durationMs: 0, tokens: null },
          month: { runs: 0, durationMs: 0, tokens: null },
        },
      ),
    /** As `ExternalApps.updateSecret`: declared names only, an empty value refused, the list says only present/absent */
    /** As the host (#371): only an app that exists */
    setShared: async (appId: string, projectId: string, shared: boolean): Promise<void> => {
      const a = this.registry.externalAppList.find((x) => sameApp(x, { appId, projectId }))
      if (!a) throw new Error(`No such app: ${appId}`)
      if (shared) a.shared = true
      else delete a.shared
      this.sharedWrites.push({ appId, projectId, shared })
      this.emit({ type: 'external_apps_changed' })
    },
    /** As the host (#1938): a project app only, marked `stopped` */
    setOff: async (appId: string, projectId: string, off: boolean): Promise<void> => {
      const a = this.registry.externalAppList.find((x) => sameApp(x, { appId, projectId }))
      if (!a) throw new Error(`No such app: ${appId}`)
      if (off) Object.assign(a, { off: true, status: 'stopped' })
      else delete a.off
      this.emit({ type: 'external_apps_changed' })
    },
    setSecret: async (appId: string, projectId: string | null, name: string, value: string | null, machine?: string): Promise<void> => {
      const a = this.registry.externalAppList.find((x) => sameApp(x, { appId, projectId, machine }))
      if (!a) throw new Error(noSuchAppText({ projectId, appId }))
      const slot = a.secrets?.find((s) => s.name === name)
      if (value !== null) {
        if (!slot) throw new Error(`This app does not declare a secret named ${name}`)
        if (value.length === 0) throw new Error('Enter a value, or clear the secret instead')
      }
      this.secretWrites.push({ appId, projectId, name, value })
      if (slot) slot.set = value !== null
      this.emit({ type: 'external_apps_changed' })
    },
  }

  constructor(
    private readonly emit: Emit,
    private readonly registry: AppRegistry,
  ) {}
}
