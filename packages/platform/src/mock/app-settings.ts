import type { HostCalls } from '../ports/index.js'
import { appKeyOf, noSuchAppText, sameApp, secretValueProblem } from '@cc/protocol/client'
import type { AppPermission, AppUsage, ExternalAppInfo } from '@cc/protocol/client'
import type { AppRegistry } from './app-registry.js'
import type { Emit } from './event-bus.js'

export class AppSettingsMock {
  readonly secretWrites: { appId: string; projectId: string | null; name: string; value: string | null }[] = []
  readonly appPermissions = new Map<string, AppPermission[]>()
  readonly appUsage = new Map<string, AppUsage>()
  readonly forgottenPermissions: { appId: string; projectId: string | null; capability: string }[] = []
  readonly apps: Pick<HostCalls['apps'], 'permissions' | 'forgetPermission' | 'usage' | 'setOff' | 'setSecret'> = {
    permissions: async ({ appId, projectId }) => structuredClone(this.appPermissions.get(appKeyOf(projectId, appId)) ?? []),
    forgetPermission: async ({ appId, projectId, capability }) => {
      const key = appKeyOf(projectId, appId)
      this.appPermissions.set(key, (this.appPermissions.get(key) ?? []).filter((p) => p.capability !== capability))
      this.forgottenPermissions.push({ appId, projectId, capability })
    },
    usage: async ({ appId, projectId }) => structuredClone(
        this.appUsage.get(appKeyOf(projectId, appId)) ?? {
          day: { runs: 0, durationMs: 0, tokens: null },
          month: { runs: 0, durationMs: 0, tokens: null },
        },
      ),
    setOff: async ({ appId, projectId, off }) => {
      const a = this.registry.externalAppList.find((x) => sameApp(x, { appId, projectId }))
      if (!a) throw new Error(`No such app: ${appId}`)
      if (off) this.useIn(a, [])
      else if (a.off) this.useIn(a, [projectId])
    },
    setSecret: async ({ appId, projectId, name, value, machine }) => {
      const a = this.registry.externalAppList.find((x) => sameApp(x, { appId, projectId, machine }))
      if (!a) throw new Error(noSuchAppText({ projectId, appId }))
      const slot = a.secrets?.find((s) => s.name === name)
      if (value !== null) {
        if (!slot) throw new Error(`This app does not declare a secret named ${name}`)
        const problem = secretValueProblem(value)
        if (problem) throw new Error(problem)
      }
      this.secretWrites.push({ appId, projectId, name, value })
      if (slot) slot.set = value !== null
      this.emit({ type: 'external_apps_changed' })
    },
  }

  readonly addons: HostCalls['addons'] = {
    setUsedIn: async ({ addonId, projectId, projects }) => {
      const a = this.registry.externalAppList.find((x) => sameApp(x, { appId: addonId, projectId }))
      if (!a) throw new Error(noSuchAppText({ projectId, appId: addonId }))
      this.useIn(a, projects)
    },
  }

  private useIn(a: ExternalAppInfo, projects: string[]): void {
    a.usedIn = projects
    if (projects.length === 0) Object.assign(a, { off: true, status: 'stopped' })
    else delete a.off
    this.emit({ type: 'external_apps_changed' })
  }

  constructor(
    private readonly emit: Emit,
    private readonly registry: AppRegistry,
  ) {}
}
