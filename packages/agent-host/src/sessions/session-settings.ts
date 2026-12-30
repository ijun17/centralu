import type { RestartPolicy, SessionEvents, SessionProcesses } from './port.js'
import type { SessionChildren } from './sub-modules.js'
import type { SessionAccess } from './session-access.js'
import type { ToolRegistry } from './tool-registry.js'
import type { SessionCore, SessionTable } from './session-core.js'
import type { NormalizedEvent, SessionInfo, SettingsApplied } from '@cc/protocol'
import type { SettingsHand } from './ports.js'
import { AGENT_UPDATE_LABEL, FORMAT_CHARS, SESSION_NAME_HIDDEN, applyBackgroundTasks, cardOrTurn, displayName, stopSeen, type StopMark } from '@cc/protocol'
import { rpcError } from '../kernel/rpc-error.js'
import type { SessionsModules } from './other-modules.js'

export type SessionSettingsHost = Pick<SessionCore, 'emit' | 'handles' | 'meta' | 'store' | 'writeSession'> & Pick<SessionTable, 'requireHandle' | 'sessionOf'>

export type SessionSettingsOwn = {
  readonly access: Pick<SessionAccess, 'openSession'>
  readonly children: Pick<SessionChildren, 'choiceError'>
  readonly events: Pick<SessionEvents, 'onEvent' | 'settleState'>
  readonly processes: Pick<SessionProcesses, 'restartSession' | 'resuming' | 'running'>
  readonly restartPolicy: Pick<RestartPolicy, 'restartAfterTurn' | 'restartCause' | 'rightsChanged' | 'settingsDrifted' | 'waitsForInput'>
  readonly toolRegistry: Pick<ToolRegistry, 'toolLabel'>
}

export class SessionSettings {
  constructor(
    private readonly host: SessionSettingsHost,
    private readonly own: () => SessionSettingsOwn,
    private readonly modules: () => Pick<SessionsModules, 'usage'>,
  ) {}

  async updateSettings(
    sessionId: string,
    s: { model?: string | null; effort?: string | null; verbosity?: string | null; serviceTier?: string | null },
    by: SettingsHand = 'person',
  ): Promise<SessionInfo & { applied: SettingsApplied }> {
    if (by !== 'person') await this.checkChoice(this.own().access.openSession(sessionId), s)
    const m = this.own().access.openSession(sessionId)
    if (s.model !== undefined && s.model !== m.model) this.modules().usage.ledger.note(sessionId, 'model_change')
    this.host.writeSession(m, {
      ...(s.model !== undefined ? { model: s.model } : {}),
      ...(s.effort !== undefined ? { effort: s.effort } : {}),
      ...(s.verbosity !== undefined ? { verbosity: s.verbosity } : {}),
      ...(s.serviceTier !== undefined ? { serviceTier: s.serviceTier } : {}),
    })
    this.host.store.sessions.upsertSession(m)
    if ((s.model !== undefined || s.effort !== undefined) && m.projectId && typeof by !== 'object') {
      const before = this.host.store.projects.projectToolDefaults(m.projectId)[m.tool]
      this.host.store.projects.setProjectToolDefaults(m.projectId, m.tool, { model: m.model, effort: m.effort })
      if ((before?.model ?? null) !== (m.model || null) || (before?.effort ?? null) !== (m.effort || null)) this.host.emit({ type: 'projects_changed' })
    }
    this.host.emit({
      type: 'settings_changed',
      sessionId,
      model: m.model,
      effort: m.effort,
      verbosity: m.verbosity,
      serviceTier: m.serviceTier,
      ...(by === 'person' ? { person: true } : typeof by === 'object' ? { bySession: by.session } : { by }),
    })

    await this.own().processes.resuming.get(sessionId)?.catch(() => {})

    const handle = this.host.handles.get(sessionId)
    const running = this.own().processes.running.get(sessionId)
    if (running && handle?.updateSettings && !this.own().restartPolicy.rightsChanged(sessionId)) {
      const resetsEffort = s.effort === null && !!s.model && s.model !== running.model
      handle.updateSettings(resetsEffort || s.effort ? s : { ...s, effort: undefined })
      if (s.model) running.model = s.model
      if (s.effort || resetsEffort) running.effort = s.effort ?? null
    }

    const drifted = this.own().restartPolicy.settingsDrifted(sessionId)

    let applied: SettingsApplied = 'saved'
    if (drifted && handle) {
      if (cardOrTurn(m) !== null || this.own().restartPolicy.waitsForInput(sessionId, m)) {
        this.own().restartPolicy.restartAfterTurn.add(sessionId)
        applied = 'after_turn'
      } else {
        applied = (await this.own().processes.restartSession(sessionId, this.own().restartPolicy.restartCause(sessionId))).resumed ? 'restarted' : 'saved'
      }
    }

    return { ...m, live: this.host.handles.has(sessionId), applied }
  }

  private async checkChoice(m: SessionInfo, s: { model?: string | null; effort?: string | null }): Promise<void> {
    const effort = s.effort ?? (s.model ? m.effort : undefined)
    const wrong = await this.own().children.choiceError(m.tool, s.model ?? undefined, effort ?? undefined, s.model ?? m.model ?? undefined)
    if (wrong) throw rpcError(wrong)
  }

  async stopBackgroundTask(sessionId: string, taskId: string): Promise<void> {
    const handle = this.host.requireHandle(sessionId)
    const task = this.host.meta.get(sessionId)?.backgroundTasks.find((t) => t.id === taskId && t.status === 'running')
    if (!task) throw rpcError('That background task is no longer running')
    if (!task.stoppable || !handle.stopBackgroundTask) {
      throw rpcError('This task cannot be stopped on its own')
    }
    await handle.stopBackgroundTask(taskId)
  }

  clearBackgroundTasks(sessionId: string): void {
    const m = this.host.sessionOf(sessionId)
    const e: NormalizedEvent = { type: 'background_tasks', sessionId, live: m.backgroundTasks.filter((t) => t.status === 'running'), clearEnded: true }
    this.host.writeSession(m, { backgroundTasks: applyBackgroundTasks(m.backgroundTasks, e) })
    this.host.emit(e)
  }

  noteAgentMoved(sessionId: string, from: string, to: string): void {
    const m = this.host.meta.get(sessionId)
    if (!m) return
    const label = this.own().toolRegistry.toolLabel(m.tool)
    this.own().events.onEvent({
      type: 'notice',
      sessionId,
      level: 'info',
      from: 'Centralu',
      label: AGENT_UPDATE_LABEL,
      text: `${label} restarted on ${to} (was ${from}). The conversation continues.`,
    })
  }

  noteAgentMoveFailed(sessionId: string, to: string, why: string): void {
    const m = this.host.meta.get(sessionId)
    if (!m) return
    this.own().events.onEvent({
      type: 'notice',
      sessionId,
      level: 'warning',
      from: 'Centralu',
      label: AGENT_UPDATE_LABEL,
      text: `${this.own().toolRegistry.toolLabel(m.tool)} could not restart on ${to}: ${why}. The session stays on its current version; restart it to try again.`,
    })
  }

  rename(sessionId: string, name: string): void {
    const m = this.host.sessionOf(sessionId)
    if (FORMAT_CHARS.test(name)) throw rpcError(SESSION_NAME_HIDDEN)
    const next = displayName(name)
    if (!next) throw rpcError('Session name cannot be empty')
    this.host.writeSession(m, { name: next, autoNamed: false })
    this.host.store.sessions.upsertSession(m)
    this.host.emit({ type: 'session_title', sessionId, title: next, auto: false })
  }

  clearError(sessionId: string, mark: StopMark): { cleared: boolean; newer: boolean } {
    const m = this.host.sessionOf(sessionId)
    const newer = m.state === 'error' && m.lastSeq > mark.seq && (mark.at === undefined || mark.at !== m.interruption?.at)
    const cleared = m.state === 'error' && !newer
    if (cleared) this.own().events.settleState(m, { type: 'state_change', sessionId, state: 'idle', reason: 'error_cleared' })
    this.markRead(sessionId, mark)
    return { cleared, newer }
  }

  markRead(sessionId: string, mark: StopMark): void {
    const m = this.host.meta.get(sessionId)
    const interruption = m && stopSeen(m, mark)
    if (!interruption) return
    this.host.writeSession(m, { interruption })
    this.host.store.sessions.upsertSession(m)
    this.host.emit({ type: 'interruption', sessionId, interruption })
  }
}
