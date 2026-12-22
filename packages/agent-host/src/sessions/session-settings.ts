import type { SessionCore } from './session-core.js'
import type { NormalizedEvent, PermissionPreset, SessionInfo, SettingsApplied } from '@cc/protocol'
import type { RestartPolicy } from './restart-policy.js'
import type { SettingsHand } from './ports.js'
import { FORMAT_CHARS, SESSION_NAME_HIDDEN, applyBackgroundTasks, displayName } from '@cc/protocol'
import { inTurn } from '../idle.js'
import { rpcError } from '../kernel/rpc-error.js'
import type { RestartHost } from './restart-policy.js'
import type { SessionEvents, SessionEventsHost } from './session-events.js'
import type { SessionRecordHost } from './session-record.js'
import type { SessionStartsHost } from './session-start.js'
import type { WorktreeHost } from './worktree/index.js'
import type { SessionProcesses } from './session-processes.js'
import type { SessionsModules } from './other-modules.js'

export type SessionSettingsHost = Pick<SessionCore, 'emit' | 'handles' | 'meta' | 'onEvent' | 'store' | 'writeSession'> &
  Pick<SessionStartsHost, 'openSession' | 'toolLabel'> &
  { readonly restartPolicy: RestartPolicy } &
  Pick<RestartHost, 'restartSession' | 'running'> &
  Pick<SessionRecordHost, 'sessionOf'> &
  Pick<SessionEventsHost, 'requireHandle'> & { readonly events: Pick<SessionEvents, 'settleState'> } &
  Pick<WorktreeHost, 'resuming'> & {
    readonly processes: Pick<SessionProcesses, 'toolRefusal'>
  }

export class SessionSettings {
  constructor(
    private readonly host: SessionSettingsHost,
    private readonly modules: () => Pick<SessionsModules, 'usage'>,
  ) {}

  async updateSettings(
    sessionId: string,
    s: { model?: string | null; effort?: string | null; verbosity?: string | null; serviceTier?: string | null; permissionPreset?: PermissionPreset },
    by: SettingsHand = 'person',
  ): Promise<SessionInfo & { applied: SettingsApplied }> {
    const m = this.host.openSession(sessionId)
    if (s.model !== undefined && s.model !== m.model) this.modules().usage.ledger.note(sessionId, 'model_change')
    this.host.writeSession(m, {
      ...(s.model !== undefined ? { model: s.model } : {}),
      ...(s.effort !== undefined ? { effort: s.effort } : {}),
      ...(s.verbosity !== undefined ? { verbosity: s.verbosity } : {}),
      ...(s.serviceTier !== undefined ? { serviceTier: s.serviceTier } : {}),
      ...(s.permissionPreset ? { permissionPreset: s.permissionPreset } : {}),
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
      permissionPreset: m.permissionPreset,
      ...(by === 'person' ? { person: true } : typeof by === 'object' ? { bySession: by.session } : { by }),
    })

    await this.host.resuming.get(sessionId)?.catch(() => {})

    const handle = this.host.handles.get(sessionId)
    const running = this.host.running.get(sessionId)
    if (running && handle?.updateSettings && !this.host.restartPolicy.rightsChanged(sessionId)) {
      handle.updateSettings(s)
      if (s.model !== undefined) running.model = s.model
      if (s.effort !== undefined) running.effort = s.effort
    }

    const drifted = this.host.restartPolicy.settingsDrifted(sessionId)

    let applied: SettingsApplied = 'saved'
    if (drifted && handle) {
      if (inTurn(m.state) || this.host.restartPolicy.waitsForInput(sessionId, m)) {
        this.host.restartPolicy.restartAfterTurn.add(sessionId)
        applied = 'after_turn'
      } else {
        applied = (await this.host.restartSession(sessionId, this.host.restartPolicy.restartCause(sessionId))).resumed ? 'restarted' : 'saved'
      }
    }

    return { ...m, live: this.host.handles.has(sessionId), applied }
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
    const label = this.host.toolLabel(m.tool)
    this.host.onEvent({
      type: 'notice',
      sessionId,
      level: 'info',
      from: 'Centralu',
      label: 'agent update',
      text: `${label} restarted on ${to} (was ${from}). The conversation continues.`,
    })
  }

  noteAgentMoveFailed(sessionId: string, to: string, why: string): void {
    const m = this.host.meta.get(sessionId)
    if (!m) return
    this.host.onEvent({
      type: 'notice',
      sessionId,
      level: 'warning',
      from: 'Centralu',
      label: 'agent update',
      text: `${this.host.toolLabel(m.tool)} could not restart on ${to}: ${why}. The session stays on its current version; restart it to try again.`,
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

  clearError(sessionId: string, seq: number): { cleared: boolean; newer: boolean } {
    const m = this.host.sessionOf(sessionId)
    const newer = m.state === 'error' && m.lastSeq > seq
    const cleared = m.state === 'error' && !newer
    if (cleared) this.host.events.settleState(m, { type: 'state_change', sessionId, state: 'idle', reason: 'error_cleared' })
    this.markRead(sessionId, seq)
    return { cleared, newer }
  }

  markRead(sessionId: string, seq: number): void {
    const m = this.host.meta.get(sessionId)
    if (!m) return
    this.host.writeSession(m, { lastReadSeq: Math.max(m.lastReadSeq, seq) })
    this.host.store.sessions.markRead(sessionId, seq)
  }
}
