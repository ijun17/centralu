import { appKeyOf } from '@cc/protocol/client'
import type { AppErrorBundle, AppRun, ExternalAppInfo, NormalizedEvent } from '@cc/protocol/client'
import type { AppToolResult } from '../ports/index.js'
import { isAppToolResult } from '../app-tool-result.js'
import type { Emit } from './event-bus.js'

export class AppRegistry {
  readonly appErrors = new Map<string, AppErrorBundle[]>()
  recordAppError(appId: string, projectId: string | null, bundle: AppErrorBundle): void {
    const key = appKeyOf(projectId, appId)
    this.appErrors.set(key, [bundle, ...(this.appErrors.get(key) ?? [])])
    this.emit({ type: 'external_apps_changed' })
  }
  readonly pinnedInstances = new Map<string, { appId: string; projectId: string | null; uri: string }>()
  readonly appRuns = new Map<string, AppRun[]>()
  readonly inlineInstances = new Map<string, { sessionId: string; appId: string; projectId: string | null }>()
  readonly inlineRecords = new Map<
    string,
    {
      appId: string
      projectId: string | null
      tool: string
      toolInput: Record<string, unknown>
      toolResult?: AppToolResult
      cancelled?: string
      instanceId: string | null
    }
  >()
  externalAppList: ExternalAppInfo[] = []
  setExternalApps(list: ExternalAppInfo[]): void {
    this.externalAppList = structuredClone(list)
    this.emit({ type: 'external_apps_changed' })
  }

  recordInlineView(event: NormalizedEvent): void {
    if (event.type === 'app_view') {
      const key = `${event.sessionId} ${event.callId}`
      const rec = this.inlineRecords.get(key)
      if (event.phase === 'open' && event.instanceId) {
        this.inlineInstances.set(event.instanceId, { sessionId: event.sessionId, appId: event.appId, projectId: event.projectId })
        this.inlineRecords.set(key, {
          appId: event.appId,
          projectId: event.projectId,
          tool: event.tool,
          toolInput: event.toolInput ?? {},
          instanceId: event.instanceId,
        })
      } else if (event.phase === 'closed' && rec) {
        rec.instanceId = null
      } else if (event.phase === 'result' && rec) {
        if (event.kept === false) this.inlineRecords.delete(key)
        else if (isAppToolResult(event.toolResult)) rec.toolResult = event.toolResult
      } else if (event.phase === 'cancelled' && rec) {
        if (event.kept === false) this.inlineRecords.delete(key)
        else rec.cancelled = event.reason ?? ''
      } else if (event.phase === 'rejected') {
        this.inlineRecords.delete(key)
      }
    }
  }

  constructor(
    private readonly emit: Emit,
  ) {}
}
