import type { HostTenure, RestartPolicy, SessionEvents, SessionStarts, TurnContinue } from './port.js'
import type { SessionAccess } from './session-access.js'
import type { ExternalConversations } from './external-conversations.js'
import type { LaunchInputs } from './launch-inputs.js'
import type { RunningConfig, SessionCore, SessionTable } from './session-core.js'
import { cardOrTurn, lossWithoutStop, needsAnswer, type RebuildCause, type SessionInfo, type ToolName } from '@cc/protocol'
import type { SessionRecord } from './session-record.js'
import type { EventSink, SessionHandle } from '../adapters/contract.js'
import { inTurn, sessionIdle, type SessionIdle } from '../idle.js'
import { rpcError } from '../kernel/rpc-error.js'
import type { ToolRegistry } from './tool-registry.js'
import type { SessionWorktree } from './worktree/port.js'
import type { SessionContext } from './context/port.js'
import type { WakeRefused } from './session-texts.js'
import { sessionDemands, unfitError } from './tool-fit.js'
import type { SessionsModules } from './other-modules.js'

export type SessionProcessesHost = Pick<SessionCore, 'adapters' | 'dropHandle' | 'emit' | 'handles' | 'meta' | 'starting'> & Pick<SessionTable, 'sessionOf'>

export type SessionProcessesOwn = {
  readonly access: Pick<SessionAccess, 'notBeingRemoved'>
  readonly context: Pick<SessionContext, 'selfCompaction'>
  readonly events: Pick<SessionEvents, 'closeHandle' | 'onEvent' | 'settleState'>
  readonly externals: Pick<ExternalConversations, 'stampExternalSynced'>
  readonly launchInputs: Pick<LaunchInputs, 'settingFilesFor'>
  readonly record: Pick<SessionRecord, 'closeStream'>
  readonly restartPolicy: Pick<RestartPolicy, 'clearBackgroundHold' | 'deferredRestarts' | 'disposeForRestart' | 'launchSettingsRestartAfterTurn' | 'restartAfterTurn' | 'restartReasons' | 'trustRestartNotice'>
  readonly starts: Pick<SessionStarts, 'creating' | 'doResumeSession' | 'forgetConversation' | 'untrusted'>
  readonly tenure: Pick<HostTenure, 'refuseWhileLettingGo'>
  readonly toolRegistry: Pick<ToolRegistry, 'refusal' | 'usable'>
  readonly turnContinue: Pick<TurnContinue, 'forget'>
  readonly worktree: Pick<SessionWorktree, 'worktrees'>
}

export class SessionProcesses {
  constructor(
    private readonly host: SessionProcessesHost,
    private readonly own: () => SessionProcessesOwn,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
  ) {}

  readonly running = new Map<string, RunningConfig>()
  readonly resuming = new Map<
    string,
    Promise<{ session: SessionInfo; resumed: boolean; reason?: string; lockedElsewhere?: boolean }>
  >()
  readonly processesClosing = new Map<string, Promise<void>>()
  readonly leaving = new Map<string, WakeRefused>()
  private picks = 0
  private readonly lastPick = new WeakMap<Readonly<SessionInfo>, number>()
  async resumeSession(
    sessionId: string,
  ): Promise<{ session: SessionInfo; resumed: boolean; reason?: string; lockedElsewhere?: boolean }> {
    const going = this.processesClosing.get(sessionId)
    if (going) await going
    this.own().tenure.refuseWhileLettingGo()
    const inflight = this.resuming.get(sessionId)
    if (inflight) return inflight
    const p = this.own().starts.doResumeSession(sessionId).finally(() => {
      this.resuming.delete(sessionId)
      if (!this.host.handles.has(sessionId)) this.own().restartPolicy.trustRestartNotice.delete(sessionId)
    })
    this.resuming.set(sessionId, p)
    return p
  }

  changing(): Promise<unknown>[] {
    return [...this.processesClosing.values(), ...this.resuming.values(), ...this.own().starts.creating, ...[...this.host.starting.values()].flatMap((s) => s.ended ?? [])]
  }

  noticeTrustRestart(sessionId: string): void {
    if (!this.own().restartPolicy.trustRestartNotice.delete(sessionId)) return
    const m = this.host.meta.get(sessionId)
    if (!m) return
    const text = this.modules().projects.registry.projectTrusted(m.projectId)
      ? "Restarted the agent to apply this project's new trust: it now reads the project's own settings and instruction files (CLAUDE.md, AGENTS.md)."
      : "Stopped the agent: this project is no longer trusted. Its sessions can't start and its mini apps don't run until you trust it."
    this.own().events.onEvent({ type: 'notice', sessionId, level: 'info', from: 'Centralu', label: 'restart', text })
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
      sink: (e) => this.own().events.onEvent(e, handle),
      own: (h) => {
        handle = h
      },
    }
  }

  toolRefusal(m: SessionInfo, tool: ToolName = m.tool): string | null {
    return this.own().toolRegistry.refusal(tool, sessionDemands(this.own().launchInputs.settingFilesFor(m)))
  }

  startRefusal(m: SessionInfo, tool: ToolName = m.tool): string | null {
    return this.own().starts.untrusted(m.projectId) ?? this.toolRefusal(m, tool)
  }

  async switchTool(sessionId: string, tool: ToolName): Promise<SessionInfo> {
    this.own().access.notBeingRemoved(sessionId)
    this.own().tenure.refuseWhileLettingGo()
    const m = this.host.sessionOf(sessionId)
    const asItIs = () => ({ ...this.host.sessionOf(sessionId), live: this.host.handles.has(sessionId) })
    const pick = ++this.picks
    if (m.tool === tool) {
      this.lastPick.set(m, pick)
      await this.processesClosing.get(sessionId)
      return asItIs()
    }

    const adapter = this.host.adapters.get(tool)
    if (!adapter) throw rpcError(`Unknown tool: ${tool}`, 'tool_not_installed')
    const refused = this.startRefusal(m, tool)
    if (refused) throw unfitError(refused)

    const d = await this.own().toolRegistry.usable(adapter)
    if (!d.installed || !d.loggedIn) {
      throw rpcError(`Cannot use ${tool}: ${d.detail}`, 'tool_not_installed')
    }
    const outdated = () => {
      this.host.sessionOf(sessionId)
      if ((this.lastPick.get(m) ?? 0) > pick) return true
      this.lastPick.set(m, pick)
      return false
    }
    const late = outdated()
    const change = () => {
      if (outdated()) return
      const before = m.interruption ?? null
      const interruption = lossWithoutStop(before)
      this.own().starts.forgetConversation(m, { tool, model: null, effort: null, verbosity: null, serviceTier: null, interruption })
      this.own().turnContinue.forget(sessionId)
      this.own().context.selfCompaction.forget(sessionId)
      if (interruption !== before) this.host.emit({ type: 'interruption', sessionId, interruption })
      this.own().events.settleState(m, { type: 'state_change', sessionId, state: 'idle', reason: 'tool_changed' })
    }
    await this.closeProcess(sessionId, (hadProcess) => {
      if (hadProcess) this.processEnded(sessionId)
      change()
    }, () => late || m.tool === tool)
    return asItIs()
  }

  sessionIdle(sessionId: string): SessionIdle {
    if (this.own().worktree.worktrees.worktreeCleanupBlocks(sessionId)) return { idle: false, reason: 'turn' }
    const m = this.host.sessionOf(sessionId)
    return sessionIdle(m, {
      running: this.host.handles.has(sessionId),
      reportsBackground: !!this.host.adapters.get(m.tool)?.capabilities.backgroundTasks,
    })
  }

  inputQueued(sessionId: string): boolean {
    return (this.host.handles.get(sessionId)?.queuedInputs?.() ?? 0) > 0 || this.own().context.selfCompaction.requested(sessionId)
  }

  waitsOn(sessionId: string): string[] {
    return [...this.host.meta.values()].filter((s) => s.askedBy === sessionId && cardOrTurn(s) !== null).map((s) => s.id)
  }

  async sleepSession(sessionId: string): Promise<boolean> {
    const h = this.host.handles.get(sessionId)
    if (!h || this.resuming.has(sessionId) || this.own().restartPolicy.deferredRestarts.has(sessionId) || this.processesClosing.has(sessionId) || this.leaving.has(sessionId)) return false
    if (!this.sessionIdle(sessionId).idle || this.inputQueued(sessionId) || this.waitsOn(sessionId).length > 0) return false
    this.host.dropHandle(sessionId)
    this.running.delete(sessionId)
    this.host.emit({ type: 'session_live', sessionId, live: false, reason: 'asleep' })
    await this.closing(sessionId, this.own().events.closeHandle(sessionId, h).then(() => this.processEnded(sessionId)))
    return true
  }

  private processEnded(sessionId: string): void {
    this.own().externals.stampExternalSynced(sessionId)
    this.own().record.closeStream(sessionId)
    this.endTurnWithProcess(sessionId)
  }

  async closeProcess(sessionId: string, closed: (hadProcess: boolean) => void, unless = () => false): Promise<void> {
    try {
      if (this.processesClosing.has(sessionId)) await this.processesClosing.get(sessionId)
    } catch {}
    if (unless()) return
    const handle = this.host.handles.get(sessionId)
    if (!handle) return closed(false)
    await this.closing(sessionId, this.own().events.closeHandle(sessionId, handle).then(() => {
      this.host.dropHandle(sessionId)
      this.running.delete(sessionId)
      closed(true)
    }))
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
    this.own().restartPolicy.restartReasons.set(sessionId, cause ?? 'new_process')
    if (cause === 'launch_settings') console.error(`[sessions] restarting ${sessionId}: launch settings changed or previously unrecorded`)
    this.own().restartPolicy.restartAfterTurn.delete(sessionId)
    this.own().restartPolicy.launchSettingsRestartAfterTurn.delete(sessionId)
    this.own().restartPolicy.clearBackgroundHold(sessionId)
  }

  async restartSession(
    sessionId: string,
    cause?: RebuildCause,
  ): Promise<{ session: SessionInfo; resumed: boolean; reason?: string }> {
    this.own().access.notBeingRemoved(sessionId)
    this.own().tenure.refuseWhileLettingGo()
    let closed = false
    const close = async () => {
      this.beginRestart(sessionId, cause)
      const h = this.host.handles.get(sessionId)
      if (!h) return
      closed = true
      await this.own().restartPolicy.disposeForRestart(sessionId, h, cause)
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
    if (!m) return
    if (inTurn(m.state)) this.own().events.onEvent({ type: 'state_change', sessionId, state: 'waiting_input', reason: 'interrupted' })
    else if (needsAnswer(m) || m.interruption?.undelivered) this.own().events.settleState(m, { type: 'state_change', sessionId, state: m.state })
  }
}
