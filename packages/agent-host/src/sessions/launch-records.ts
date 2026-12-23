import { z } from 'zod'
import type { RestartPolicy, SessionProcesses } from './port.js'
import type { LaunchInputs } from './launch-inputs.js'
import type { SessionCore } from './session-core.js'
import type { RebuildCause, SessionInfo } from '@cc/protocol'
import type { CreateSessionOpts, LaunchSettings } from '../adapters/contract.js'
import { inTurn } from '../idle.js'
import { tryParseJson } from '../kernel/json-value.js'
import type { AgentTools } from './ports.js'
import { codeIntelligenceKey } from './session-facts.js'
import type { SessionsModules } from './other-modules.js'

const KeptOpening = z.object({ conversation: z.string(), model: z.string(), effort: z.string().nullable() })

export type LaunchRecordsHost = Pick<SessionCore, 'adapters' | 'handles' | 'meta' | 'rowOf' | 'store'>

export type LaunchRecordsOwn = {
  readonly launchInputs: Pick<LaunchInputs, 'settingFilesFor'>
  readonly processes: Pick<SessionProcesses, 'restartSession' | 'resuming'>
  readonly restartPolicy: Pick<RestartPolicy, 'definitionsRestartAfterTurn' | 'launchSettingsRestartAfterTurn' | 'restartAfterTurn' | 'trustRestartNotice' | 'waitsForInput'>
  readonly tools: Pick<AgentTools, 'prefixHash'>
}

export class LaunchRecords {
  constructor(
    private readonly host: LaunchRecordsHost,
    private readonly own: () => LaunchRecordsOwn,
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

  openedWithFor(sessionId: string, conversation: string | null): NonNullable<CreateSessionOpts['openedWith']> {
    const key = `opened_with:${sessionId}`
    const kept = KeptOpening.safeParse(tryParseJson(this.host.store.settings.appSetting(key) ?? '')).data
    return {
      last: kept?.conversation === conversation ? kept : null,
      keep: (settings) => {
        if (this.host.rowOf(sessionId)) this.host.store.settings.setAppSetting(key, JSON.stringify(settings))
      },
    }
  }

  toolPrefixKey(sessionId: string): string {
    return `tool_prefix:${sessionId}`
  }

  toolPrefixHash(sessionId: string): string | null {
    return this.own().tools.prefixHash(sessionId)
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
      ...this.own().launchInputs.settingFilesFor(session),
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
      await this.applyWhenChanged(session, this.toolPrefixKey(session.id), this.toolPrefixHash(session.id), this.own().restartPolicy.definitionsRestartAfterTurn, 'instructions')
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
        this.own().restartPolicy.launchSettingsRestartAfterTurn,
        'launch_settings',
        () => {
          if (trustChange) this.own().restartPolicy.trustRestartNotice.add(session.id)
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
    if (live || this.own().processes.resuming.has(session.id)) beforeRestart?.()
    if (!live) {
      this.host.store.settings.setAppSetting(key, next)
      return
    }
    if (inTurn(session.state) || this.own().restartPolicy.waitsForInput(session.id, session)) {
      this.own().restartPolicy.restartAfterTurn.add(session.id)
      deferred.add(session.id)
      return
    }
    await this.own().processes.restartSession(session.id, cause).catch(() => {})
  }
}
