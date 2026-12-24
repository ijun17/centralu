import { z } from 'zod'
import type { RestartPolicy, SessionProcesses } from './port.js'
import type { LaunchInputs } from './launch-inputs.js'
import type { SessionCore } from './session-core.js'
import type { SessionInfo } from '@cc/protocol'
import type { CreateSessionOpts, LaunchSettings } from '../adapters/contract.js'
import { inTurn } from '../idle.js'
import { tryParseJson } from '../kernel/json-value.js'
import { codeIntelligenceKey } from './session-facts.js'
import type { SessionsModules } from './other-modules.js'

const KeptOpening = z.object({ conversation: z.string(), model: z.string(), effort: z.string().nullable() })

export type LaunchRecordsHost = Pick<SessionCore, 'adapters' | 'handles' | 'meta' | 'rowOf' | 'store'>

export type LaunchRecordsOwn = {
  readonly launchInputs: Pick<LaunchInputs, 'settingFilesFor'>
  readonly processes: Pick<SessionProcesses, 'restartSession' | 'resuming'>
  readonly restartPolicy: Pick<RestartPolicy, 'launchSettingsRestartAfterTurn' | 'restartAfterTurn' | 'trustRestartNotice'>
}

export class LaunchRecords {
  constructor(
    private readonly host: LaunchRecordsHost,
    private readonly own: () => LaunchRecordsOwn,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
  ) {}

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

  async refreshLaunchSettings(projectId: string): Promise<void> {
    await Promise.all([...this.host.meta.values()].filter((s) => s.projectId === projectId).map((s) => this.applyLaunchSettings(s)))
  }

  private async applyLaunchSettings(session: SessionInfo): Promise<void> {
    const cwd = this.host.store.sessions.sessionCwd(session.id)
    const next = cwd && this.launchSettingsFingerprint(session, cwd)
    if (!next) return
    const key = this.launchSettingsKey(session.id)
    if (this.modules().projects.registry.projectTrusted(session.projectId) && this.host.store.settings.appSetting(key) === next) return
    const live = this.host.handles.has(session.id)
    const { launchSettingsRestartAfterTurn, restartAfterTurn, trustRestartNotice } = this.own().restartPolicy
    if (live || this.own().processes.resuming.has(session.id)) trustRestartNotice.add(session.id)
    if (!live) {
      this.host.store.settings.setAppSetting(key, next)
      return
    }
    if (inTurn(session.state)) {
      restartAfterTurn.add(session.id)
      launchSettingsRestartAfterTurn.add(session.id)
      return
    }
    await this.own().processes.restartSession(session.id, 'launch_settings').catch(() => {})
  }
}
