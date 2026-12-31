import type { HostCalls } from '../ports/index.js'
import { appKeyOf, isAssistantKind, sameApp } from '@cc/protocol/client'
import type { SessionStore } from './session-store.js'
import type { AppRegistry } from './app-registry.js'

export class AppReachMock {
  readonly appAttachments = new Map<string, 'restart' | 'failed'>()
  readonly reachAsks: { sessionId: string; appId: string; projectId: string | null }[] = []

  readonly miniapps: Pick<HostCalls['miniapps'], 'reach'> = {
    reach: async ({ sessionId, appId, projectId }) => {
      this.reachAsks.push({ sessionId, appId, projectId })
      const s = this.store.sessions.get(sessionId)
      if (!s) throw new Error(`Session not found: ${sessionId}`)
      const app = this.registry.externalAppList.find((a) => sameApp(a, { projectId, appId }))
      if (!app) return { reachable: false, reason: 'unavailable' }
      const key = appKeyOf(projectId, appId)
      const own = isAssistantKind(s.kind) ? app.root === true : s.projectId !== null && s.projectId === projectId
      if (!own && app.root !== true) return { reachable: false, reason: 'other-project' }
      if (app.status === 'untrusted') return { reachable: false, reason: 'untrusted' }
      if (app.status === 'invalid' || app.status === 'unconfirmed' || app.status === 'failed') {
        return { reachable: false, reason: 'app-unusable', status: app.status }
      }
      if (app.off === true) return { reachable: false, reason: 'app-unusable', status: 'off' }
      if (!own) return { reachable: false, reason: 'other-project' }
      const live = this.appAttachments.get(`${sessionId} ${key}`)
      if (live === 'restart') return { reachable: false, reason: 'restart' }
      if (live === 'failed') return { reachable: false, reason: 'bridge-failed' }
      return { reachable: true }
    },
  }

  constructor(
    private readonly store: SessionStore,
    private readonly registry: AppRegistry,
  ) {}
}
