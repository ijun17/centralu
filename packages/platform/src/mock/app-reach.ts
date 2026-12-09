import type { AppReach } from '@cc/protocol/client'
import { appKeyOf, isAssistantKind, sameApp } from '@cc/protocol/client'
import type { SessionStore } from './session-store.js'
import type { AppRegistry } from './app-registry.js'

/** Whether a session can reach an app (#308) */
export class AppReachMock {
  /** What a live agent says about an attached app, keyed `<sessionId> <projectId|_user>/<appId>` */
  readonly appAttachments = new Map<string, 'restart' | 'failed'>()
  readonly reachAsks: { sessionId: string; appId: string; projectId: string | null }[] = []

  readonly apps = {
    /**
     * Decision 4 of #308 as session-apps.ts `reach` takes it: scope, then trust, then the app's state.
     * `appAttachments` stands for what a live Codex thread has, which only the host knows.
     */
    reach: async (sessionId: string, appId: string, projectId: string | null): Promise<AppReach> => {
      this.reachAsks.push({ sessionId, appId, projectId })
      const s = this.store.sessions.get(sessionId)
      if (!s) throw new Error(`Session not found: ${sessionId}`)
      const app = this.registry.externalAppList.find((a) => sameApp(a, { projectId, appId }))
      if (!app) return { reachable: false, reason: 'unavailable' }
      const key = appKeyOf(projectId, appId)
      const given =
        isAssistantKind(s.kind) ? projectId === null : s.projectId !== null && s.projectId === projectId
      if (!given) return { reachable: false, reason: 'other-project' }
      if (app.status === 'untrusted') return { reachable: false, reason: 'untrusted' }
      if (app.status === 'invalid' || app.status === 'unconfirmed' || app.status === 'failed') {
        return { reachable: false, reason: 'app-unusable', status: app.status }
      }
      // Turned off on this computer (#1938), as the host's `unusableAs` reads it
      if (app.off === true) return { reachable: false, reason: 'app-unusable', status: 'off' }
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
