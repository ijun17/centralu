import type { RunningConfig, SessionCore } from './session-core.js'
import type { RebuildCause, SessionInfo, ToolName } from '@cc/protocol'
import type { RestartPolicy } from './restart-policy.js'
import type { SessionRecord } from './session-record.js'
import type { EventSink, SessionHandle } from '../adapters/contract.js'
import { inTurn, sessionIdle, type SessionIdle } from '../idle.js'
import { rpcError, sessionNotFound } from '../kernel/rpc-error.js'
import type { LaunchRecordsHost } from './launch-records.js'
import type { MailSessionsHost } from '../mail/port.js'
import type { ToolRegistry } from './tool-registry.js'
import type { SessionEventsHost } from './session-events.js'
import type { SessionRecordHost } from './session-record.js'
import type { SessionStarts, SessionStartsHost } from './session-start.js'
import type { SessionWorktree } from './worktree/index.js'
import type { SessionContext } from './context/port.js'
import type { WakeRefused } from './session-texts.js'
import { sessionDemands, unfitError } from './tool-fit.js'
import type { SessionsModules } from './other-modules.js'

export type SessionProcessesHost = Pick<SessionCore, 'adapters' | 'dropHandle' | 'emit' | 'handles' | 'meta' | 'store' | 'writeSession'> &
  Pick<SessionStartsHost, 'externals' | 'openSession'> & { readonly worktrees: Pick<SessionWorktree['worktrees'], 'worktreeCleanupBlocks'> } &
  { readonly record: SessionRecord; readonly restartPolicy: RestartPolicy } &
  Pick<SessionRecordHost, 'modelWindows' | 'sessionOf'> &
  Pick<SessionEventsHost, 'notBeingRemoved'> &
  Pick<MailSessionsHost, 'events'> &
  { readonly selfCompaction: Pick<SessionContext['selfCompaction'], 'requested'> } &
  Pick<LaunchRecordsHost, 'settingFilesFor'> &
  Pick<ToolRegistry, 'refusal' | 'usable'> & {
    readonly starts: Pick<SessionStarts, 'creating' | 'doResumeSession' | 'forgetConversation' | 'untrusted'>
    refuseWhileLettingGo: () => void
    forgetPlanned: (sessionId: string) => void
  }

export class SessionProcesses {
  constructor(
    private readonly host: SessionProcessesHost,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
  ) {}

  readonly running = new Map<string, RunningConfig>()
  readonly resuming = new Map<
    string,
    Promise<{ session: SessionInfo; resumed: boolean; reason?: string; lockedElsewhere?: boolean }>
  >()
  readonly processesClosing = new Map<string, Promise<void>>()
  readonly leaving = new Map<string, WakeRefused>()
  async resumeSession(
    sessionId: string,
  ): Promise<{ session: SessionInfo; resumed: boolean; reason?: string; lockedElsewhere?: boolean }> {
    const going = this.processesClosing.get(sessionId)
    if (going) await going
    this.host.refuseWhileLettingGo()
    const inflight = this.resuming.get(sessionId)
    if (inflight) return inflight
    const p = this.host.starts.doResumeSession(sessionId).finally(() => {
      this.resuming.delete(sessionId)
      if (!this.host.handles.has(sessionId)) this.host.restartPolicy.trustRestartNotice.delete(sessionId)
    })
    this.resuming.set(sessionId, p)
    return p
  }

  changing(): Promise<unknown>[] {
    return [...this.processesClosing.values(), ...this.resuming.values(), ...this.host.starts.creating]
  }

  noticeTrustRestart(sessionId: string): void {
    if (!this.host.restartPolicy.trustRestartNotice.delete(sessionId)) return
    const m = this.host.meta.get(sessionId)
    if (!m) return
    const text = this.modules().projects.registry.projectTrusted(m.projectId)
      ? "Restarted the agent to apply this project's new trust: it now reads the project's own settings and instruction files (CLAUDE.md, AGENTS.md)."
      : "Stopped the agent: this project is no longer trusted. Its sessions can't start and its apps don't run until you trust it."
    this.host.events.onEvent({ type: 'notice', sessionId, level: 'info', from: 'Centralu', label: 'restart', text })
  }

  async untilWakeWithdrawn(sessionId: string, why: WakeRefused): Promise<void> {
    const waking = this.resuming.get(sessionId)
    if (!waking) return
    this.leaving.set(sessionId, why)
    try {
      await waking.catch(() => {})
    } finally {
      this.leaving.delete(sessionId)
    }
  }

  handleSink(): { sink: EventSink; own: (h: SessionHandle) => void } {
    let handle: SessionHandle | null = null
    return {
      sink: (e) => this.host.events.onEvent(e, handle),
      own: (h) => {
        handle = h
      },
    }
  }

  toolRefusal(m: SessionInfo, tool: ToolName = m.tool): string | null {
    return this.host.refusal(tool, sessionDemands(this.host.settingFilesFor(m)))
  }

  startRefusal(m: SessionInfo, tool: ToolName = m.tool): string | null {
    return this.host.starts.untrusted(m.projectId) ?? this.toolRefusal(m, tool)
  }

  async switchTool(sessionId: string, tool: ToolName): Promise<SessionInfo> {
    this.host.notBeingRemoved(sessionId)
    this.host.refuseWhileLettingGo()
    const m = this.host.sessionOf(sessionId)
    if (m.tool === tool) return { ...m, live: this.host.handles.has(sessionId) }

    const adapter = this.host.adapters.get(tool)
    if (!adapter) throw rpcError(`Unknown tool: ${tool}`, 'tool_not_installed')
    const refused = this.startRefusal(m, tool)
    if (refused) throw unfitError(refused)

    const d = await this.host.usable(adapter)
    if (!d.installed || !d.loggedIn) {
      throw rpcError(`Cannot use ${tool}: ${d.detail}`, 'tool_not_installed')
    }
    const from = m.tool
    const stillHere = () => {
      if (this.host.meta.get(sessionId) !== m) throw sessionNotFound(sessionId)
      if (m.tool !== from) throw rpcError(`The session switched to ${m.tool} meanwhile`)
    }
    stillHere()

    const old = this.host.handles.get(sessionId)
    if (old) {
      await old.dispose().catch(() => {})
      stillHere()
      this.host.dropHandle(sessionId)
      this.running.delete(sessionId)
      this.host.record.closeStream(sessionId)
      this.endTurnWithProcess(sessionId)
    }

    const interrupted = !!m.interruption
    this.host.starts.forgetConversation(m, { tool, model: null, effort: null, verbosity: null, serviceTier: null, interruption: null })
    this.host.forgetPlanned(sessionId)
    if (interrupted) this.host.emit({ type: 'interruption', sessionId, interruption: null })
    this.host.events.settleState(m, { type: 'state_change', sessionId, state: 'idle', reason: 'tool_changed' })

    return { ...m, live: false }
  }

  sessionIdle(sessionId: string): SessionIdle {
    if (this.host.worktrees.worktreeCleanupBlocks(sessionId)) return { idle: false, reason: 'turn' }
    const m = this.host.sessionOf(sessionId)
    return sessionIdle(m, {
      running: this.host.handles.has(sessionId),
      reportsBackground: !!this.host.adapters.get(m.tool)?.capabilities.backgroundTasks && this.host.restartPolicy.backgroundKnown(sessionId),
    })
  }

  inputQueued(sessionId: string): boolean {
    return (this.host.handles.get(sessionId)?.queuedInputs?.() ?? 0) > 0 || this.host.selfCompaction.requested(sessionId)
  }

  waitsOn(sessionId: string): string[] {
    return [...this.host.meta.values()].filter((s) => s.askedBy === sessionId && inTurn(s.state)).map((s) => s.id)
  }

  async sleepSession(sessionId: string): Promise<boolean> {
    const h = this.host.handles.get(sessionId)
    if (!h || this.resuming.has(sessionId) || this.host.restartPolicy.deferredRestarts.has(sessionId) || this.processesClosing.has(sessionId) || this.leaving.has(sessionId)) return false
    if (!this.sessionIdle(sessionId).idle || this.waitsOn(sessionId).length > 0) return false
    this.host.dropHandle(sessionId)
    this.running.delete(sessionId)
    this.host.modelWindows.forget(sessionId)
    this.host.emit({ type: 'session_live', sessionId, live: false, reason: 'asleep' })
    await this.closing(sessionId, h.dispose().catch(() => {}).then(() => this.processEnded(sessionId)))
    return true
  }

  private processEnded(sessionId: string): void {
    this.host.externals.stampExternalSynced(sessionId)
    this.host.record.closeStream(sessionId)
    this.endTurnWithProcess(sessionId)
  }

  private async closing(sessionId: string, going: Promise<void>): Promise<void> {
    this.processesClosing.set(sessionId, going)
    try {
      await going
    } finally {
      this.processesClosing.delete(sessionId)
    }
  }

  private beginRestart(sessionId: string, cause: RebuildCause | undefined): void {
    if (cause) {
      this.host.restartPolicy.restartReasons.set(sessionId, cause)
      if (cause === 'launch_settings') console.error(`[sessions] restarting ${sessionId}: launch settings changed or previously unrecorded`)
    }
    this.host.restartPolicy.restartAfterTurn.delete(sessionId)
    this.host.restartPolicy.definitionsRestartAfterTurn.delete(sessionId)
    this.host.restartPolicy.launchSettingsRestartAfterTurn.delete(sessionId)
    this.noticeTrustRestart(sessionId)
    this.host.restartPolicy.clearBackgroundHold(sessionId)
  }

  async restartSession(
    sessionId: string,
    cause?: RebuildCause,
  ): Promise<{ session: SessionInfo; resumed: boolean; reason?: string }> {
    this.host.notBeingRemoved(sessionId)
    this.host.refuseWhileLettingGo()
    let closed = false
    const close = async () => {
      this.beginRestart(sessionId, cause)
      const h = this.host.handles.get(sessionId)
      if (!h) return
      closed = true
      await this.host.restartPolicy.disposeForRestart(sessionId, h, cause)
      this.host.dropHandle(sessionId)
      this.running.delete(sessionId)
      this.processEnded(sessionId)
    }
    if (this.processesClosing.has(sessionId)) this.beginRestart(sessionId, cause)
    else await this.closing(sessionId, this.resuming.get(sessionId)?.then(close, close) ?? close())
    const dropped = (reason: string) => {
      if (!closed || this.host.handles.has(sessionId)) return
      console.error(`[sessions] restart of ${sessionId.slice(0, 8)} did not bring a process up: ${reason}`)
      this.host.emit({ type: 'session_live', sessionId, live: false, reason: 'restart_failed' })
    }
    const r = await this.resumeSession(sessionId).catch((err: Error) => {
      dropped(err.message)
      throw err
    })
    if (!r.resumed) dropped(r.reason ?? 'unknown')
    return r
  }

  endTurnWithProcess(sessionId: string): void {
    const m = this.host.meta.get(sessionId)
    if (m && inTurn(m.state)) this.host.events.onEvent({ type: 'state_change', sessionId, state: 'waiting_input', reason: 'interrupted' })
  }
}
