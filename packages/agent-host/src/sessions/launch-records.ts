import type { SessionCore } from './session-core.js'
import type { RebuildCause, SessionInfo } from '@cc/protocol'
import type { RestartPolicy } from './restart-policy.js'
import type { CreateSessionOpts, LaunchSettings } from '../adapters/contract.js'
import { inTurn } from '../idle.js'
import type { AgentTools } from './ports.js'
import type { RestartHost } from './restart-policy.js'
import { codeIntelligenceKey } from './session-facts.js'
import type { SessionsModules } from './other-modules.js'
import type { WorktreeHost } from './worktree/index.js'

export type LaunchRecordsHost = Pick<SessionCore, 'adapters' | 'handles' | 'meta' | 'rowOf' | 'store'> &
  { readonly restartPolicy: RestartPolicy } &
  Pick<RestartHost, 'restartSession'> &
  Pick<WorktreeHost, 'resuming'> &
  {
    readonly tools: Pick<AgentTools, 'prefixHash'>
    settingFilesFor: (m: Pick<SessionInfo, 'id' | 'kind' | 'projectId' | 'appId'>) => Pick<CreateSessionOpts, 'projectTrusted' | 'noSettingFiles'>
  }

export class LaunchRecords {
  constructor(
    private readonly host: LaunchRecordsHost,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
  ) {}

  backgroundTasksKey(sessionId: string): string {
    return `background_tasks:${sessionId}`
  }

  rememberBackgroundTasks(m: SessionInfo): void {
    this.host.store.settings.setAppSetting(this.backgroundTasksKey(m.id), JSON.stringify(m.backgroundTasks.filter((t) => t.status === 'running')))
  }

  runningCostFor(sessionId: string, resumed: boolean): NonNullable<CreateSessionOpts['runningCost']> {
    const key = `running_cost:${sessionId}`
    return {
      last: resumed ? this.host.store.settings.amountSetting(key) : null,
      keep: (total) => {
        if (this.host.rowOf(sessionId)) this.host.store.settings.setAppSetting(key, String(total))
      },
    }
  }

  toolPrefixKey(sessionId: string): string {
    return `tool_prefix:${sessionId}`
  }

  toolPrefixHash(sessionId: string): string | null {
    return this.host.tools.prefixHash(sessionId)
  }

  rememberToolPrefix(sessionId: string): void {
    const hash = this.toolPrefixHash(sessionId)
    if (hash) this.host.store.settings.setAppSetting(this.toolPrefixKey(sessionId), hash)
  }

  launchSettingsFor(session: Pick<SessionInfo, 'id' | 'kind' | 'projectId' | 'appId' | 'model' | 'effort' | 'verbosity' | 'serviceTier' | 'permissionPreset'>, cwd: string): LaunchSettings {
    return {
      cwd,
      model: session.model ?? undefined,
      effort: session.effort ?? undefined,
      verbosity: session.verbosity ?? undefined,
      serviceTier: session.serviceTier ?? undefined,
      permissionPreset: session.permissionPreset,
      ...this.host.settingFilesFor(session),
      ...(this.codeIntelligenceOffFor(session.id) ? { noCodeIntelligence: true } : {}),
    }
  }

  codeIntelligenceOffFor(sessionId: string): boolean {
    return this.host.store.settings.appSetting(codeIntelligenceKey(sessionId)) === 'off'
  }

  launchSettingsKey(sessionId: string): string {
    return `launch_settings:${sessionId}`
  }

  launchSettingsFingerprint(session: SessionInfo, cwd: string): string | null {
    const adapter = this.host.adapters.get(session.tool)
    return adapter?.launchSettingsFingerprint?.(this.launchSettingsFor(session, cwd)) ?? null
  }

  rememberLaunchSettings(session: SessionInfo, cwd: string): void {
    const fingerprint = this.launchSettingsFingerprint(session, cwd)
    if (fingerprint) this.host.store.settings.setAppSetting(this.launchSettingsKey(session.id), fingerprint)
  }

  async refreshToolDefinitions(): Promise<void> {
    await this.refreshLaunchSettings()
    for (const session of [...this.host.meta.values()]) {
      await this.applyWhenChanged(session, this.toolPrefixKey(session.id), this.toolPrefixHash(session.id), this.host.restartPolicy.definitionsRestartAfterTurn, 'instructions')
    }
  }

  async refreshLaunchSettings(projectId?: string, trustChange = false): Promise<void> {
    const atOnce: Promise<void>[] = []
    for (const session of [...this.host.meta.values()]) {
      if (projectId !== undefined && session.projectId !== projectId) continue
      const cwd = this.host.store.sessions.sessionCwd(session.id)
      if (!cwd) continue
      const applying = this.applyWhenChanged(
        session,
        this.launchSettingsKey(session.id),
        this.launchSettingsFingerprint(session, cwd),
        this.host.restartPolicy.launchSettingsRestartAfterTurn,
        'launch_settings',
        () => {
          if (trustChange) this.host.restartPolicy.trustRestartNotice.add(session.id)
        },
        session.projectId !== null && !this.modules().projects.registry.projectTrusted(session.projectId),
      )
      if (trustChange) atOnce.push(applying)
      else await applying
    }
    await Promise.all(atOnce)
  }

  async applyWhenChanged(
    session: SessionInfo,
    key: string,
    next: string | null,
    deferred: Set<string>,
    cause: RebuildCause,
    beforeRestart?: () => void,
    always = false,
  ): Promise<void> {
    if (!next || (!always && this.host.store.settings.appSetting(key) === next)) return
    const live = this.host.handles.has(session.id)
    if (live || this.host.resuming.has(session.id)) beforeRestart?.()
    if (!live) {
      this.host.store.settings.setAppSetting(key, next)
      return
    }
    if (inTurn(session.state) || this.host.restartPolicy.waitsForInput(session.id, session)) {
      this.host.restartPolicy.restartAfterTurn.add(session.id)
      deferred.add(session.id)
      return
    }
    await this.host.restartSession(session.id, cause).catch(() => {})
  }
}
