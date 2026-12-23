import type { HostTenure, SessionEvents, SessionProcesses } from './port.js'
import type { LaunchRecords } from './launch-records.js'
import type {
  RebuildCause,
  NormalizedEvent,
  SessionInfo,
} from '@cc/protocol'
import {
  liveBackgroundTasks,
} from '@cc/protocol'
import { endedTaskName } from '../adapters/background-events.js'
import type { SessionHandle } from '../adapters/contract.js'
import { inTurn } from '../idle.js'
import type { SessionCore } from './session-core.js'
import { HOUR_MS } from '../kernel/time-constants.js'

const BACKGROUND_UNKNOWN_MAX_MS = 2 * HOUR_MS

const BACKGROUND_HOLD_MAX_MS = HOUR_MS

export type RestartHost = Pick<SessionCore, 'handles' | 'meta' | 'store'>

export type RestartOwn = {
  readonly events: Pick<SessionEvents, 'onEvent'>
  readonly launches: Pick<LaunchRecords, 'backgroundTasksKey' | 'rememberBackgroundTasks'>
  readonly processes: Pick<SessionProcesses, 'inputQueued' | 'restartSession' | 'running'>
  readonly tenure: Pick<HostTenure, 'lettingGo'>
}

export class RestartPolicy {
  constructor(
    private readonly host: RestartHost,
    private readonly own: () => RestartOwn,
  ) {}

  readonly restartReasons = new Map<string, RebuildCause>()

  readonly restartAfterTurn = new Set<string>()

  readonly continuingTurns = new Set<string>()

  readonly deferredRestarts = new Map<string, Promise<void>>()

  readonly definitionsRestartAfterTurn = new Set<string>()

  readonly launchSettingsRestartAfterTurn = new Set<string>()

  readonly trustRestartNotice = new Set<string>()

  readonly backgroundUnknown = new Map<string, number>()

  private readonly backgroundHolds = new Map<string, { since: number; timer: ReturnType<typeof setTimeout> }>()

  private backgroundRunning(sessionId: string): boolean {
    const m = this.host.meta.get(sessionId)
    return !!m && liveBackgroundTasks(m.backgroundTasks).length > 0
  }

  backgroundKnown(sessionId: string): boolean {
    const since = this.backgroundUnknown.get(sessionId)
    if (since === undefined) return true
    if (Date.now() - since < BACKGROUND_UNKNOWN_MAX_MS) return false
    this.backgroundUnknown.delete(sessionId)
    console.error(
      `[sessions] ${sessionId.slice(0, 8)}: no word of its background work since it was adopted, for ` +
        `${Math.round(BACKGROUND_UNKNOWN_MAX_MS / 3_600_000)} h; taking it as none`,
    )
    const m = this.host.meta.get(sessionId)
    if (m) this.own().launches.rememberBackgroundTasks(m)
    return true
  }

  forgetBackground(sessionId: string): void {
    this.backgroundUnknown.delete(sessionId)
    this.clearBackgroundHold(sessionId)
    this.host.store.settings.deleteAppSetting(this.own().launches.backgroundTasksKey(sessionId))
  }

  private readonly namedEndings = new Map<string, ReadonlySet<string>>()

  endingSaid(e: NormalizedEvent): boolean {
    if (e.type !== 'notice' || e.label !== 'background task') return false
    const named = this.namedEndings.get(e.sessionId)
    return !!named && [...named].some((name) => e.text.startsWith(`${name} stopped`))
  }

  async disposeForRestart(sessionId: string, h: SessionHandle, cause: RebuildCause | undefined): Promise<void> {
    this.noticeBackgroundStopped(sessionId, cause)
    try {
      await h.dispose()
    } catch {} finally {
      this.namedEndings.delete(sessionId)
    }
  }

  private noticeBackgroundStopped(sessionId: string, cause: RebuildCause | undefined): void {
    const m = this.host.meta.get(sessionId)
    if (!m || !this.host.handles.has(sessionId)) return
    const why =
      cause === 'launch_settings' ? 'changed launch settings'
      : cause === 'instructions' ? "changed Centralu tool definitions"
      : cause === 'model_change' ? 'a model change'
      : this.own().processes.running.get(sessionId)?.permissionPreset !== m.permissionPreset ? 'a permission change'
      : 'changed settings'
    const tasks = liveBackgroundTasks(m.backgroundTasks)
    const text =
      tasks.length > 0
        ? `Restarting the agent to apply ${why}. The background work it was running stops with it: ` +
          `${tasks.map((t) => t.description).join(', ')}. Ask the agent to start it again if you still need it.`
        : this.backgroundUnknown.has(sessionId)
          ? `Restarting the agent to apply ${why}. Any background work it started before Centralu was updated ` +
            `(a dev server, a watcher) stops with it; ask the agent to start it again if you still need it.`
          : null
    if (!text) return
    this.own().events.onEvent({ type: 'notice', sessionId, level: 'warning', from: 'Centralu', label: 'restart', text })
    if (tasks.length > 0) this.namedEndings.set(sessionId, new Set(tasks.map(endedTaskName)))
  }

  restartCause(sessionId: string): RebuildCause | undefined {
    const live = this.own().processes.running.get(sessionId)
    const m = this.host.meta.get(sessionId)
    return live && m && live.model !== m.model ? 'model_change' : undefined
  }

  settingsDrifted(sessionId: string): boolean {
    const m = this.host.meta.get(sessionId)
    const live = this.own().processes.running.get(sessionId)
    return (
      !!m &&
      !!live &&
      (live.model !== m.model ||
        live.effort !== m.effort ||
        live.verbosity !== m.verbosity ||
        live.serviceTier !== m.serviceTier ||
        live.permissionPreset !== m.permissionPreset)
    )
  }

  applyDeferredRestart(sessionId: string): void {
    if (this.own().tenure.lettingGo()) return
    const session = this.host.meta.get(sessionId)
    if (!session || inTurn(session.state) || this.deferredRestarts.has(sessionId) || !(this.restartAfterTurn.has(sessionId) || this.rightsChanged(sessionId))) return
    const hold = this.backgroundHolds.get(sessionId)
    const holdExpired = !!hold && Date.now() - hold.since >= BACKGROUND_HOLD_MAX_MS
    if (!holdExpired && !this.safetyRestartPending(sessionId) && this.backgroundRunning(sessionId)) {
      this.holdForBackground(sessionId)
      return
    }
    const restarting = Promise.resolve().then(() => this.restartUnlessQueued(sessionId, session)).finally(() => {
      if (this.deferredRestarts.get(sessionId) === restarting) this.deferredRestarts.delete(sessionId)
    })
    this.deferredRestarts.set(sessionId, restarting)
    void restarting.catch(() => {})
  }

  private async restartUnlessQueued(sessionId: string, session: SessionInfo): Promise<void> {
    if (this.waitsForInput(sessionId, session)) return
    this.restartAfterTurn.delete(sessionId)
    this.clearBackgroundHold(sessionId)
    const definitions = this.definitionsRestartAfterTurn.delete(sessionId)
    const launchSettings = this.launchSettingsRestartAfterTurn.delete(sessionId)
    if (!(definitions || launchSettings || this.settingsDrifted(sessionId)) || !this.host.handles.has(sessionId)) return
    await this.own().processes.restartSession(sessionId, launchSettings ? 'launch_settings' : definitions ? 'instructions' : this.restartCause(sessionId))
  }

  waitsForInput(sessionId: string, session: SessionInfo): boolean {
    return !this.rightsChanged(sessionId) && (inTurn(session.state) || this.own().processes.inputQueued(sessionId))
  }

  rightsChanged(sessionId: string): boolean {
    const m = this.host.meta.get(sessionId)
    const live = this.own().processes.running.get(sessionId)
    return this.trustRestartNotice.has(sessionId) || (!!m && !!live && live.permissionPreset !== m.permissionPreset)
  }

  private safetyRestartPending(sessionId: string): boolean {
    return this.launchSettingsRestartAfterTurn.has(sessionId) || this.definitionsRestartAfterTurn.has(sessionId) || this.rightsChanged(sessionId)
  }

  private holdForBackground(sessionId: string): void {
    if (this.backgroundHolds.has(sessionId)) return
    const timer = setTimeout(() => {
      console.error(`[sessions] ${sessionId.slice(0, 8)}: a restart waited ${Math.round(BACKGROUND_HOLD_MAX_MS / 60_000)} min for background work; applying it at the next quiet moment`)
      this.applyDeferredRestart(sessionId)
    }, BACKGROUND_HOLD_MAX_MS)
    timer.unref?.()
    this.backgroundHolds.set(sessionId, { since: Date.now(), timer })
  }

  clearBackgroundHold(sessionId: string): void {
    const hold = this.backgroundHolds.get(sessionId)
    if (hold) clearTimeout(hold.timer)
    this.backgroundHolds.delete(sessionId)
  }
}
