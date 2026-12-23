import { ASSISTANT_CHANGE, type ExternalAppInfo, type RpcResult } from '@cc/protocol'
import type { AskChange } from '../sessions/port.js'
import { onMachine, type FindApp, type LookupTexts } from './app-lookup.js'
import type { Projects, SessionProjects } from '../projects/port.js'
import { appPlaceLabel, shown } from '../kernel/place-labels.js'
import { type WindowCalls, type WindowPort, withWindow } from '../sessions/window-rpc.js'
import type { FlowAnswer } from '../kernel/tool-answers.js'

type Snapshot = Extract<RpcResult<'apps.versions'>, { kind: 'snapshots' }>['snapshots'][number]

export type AppUpkeepTexts = LookupTexts & {
  noWindow: string
  findHint: string
  busy(label: string, calls: number, tools: readonly string[]): string
  restarted(label: string): string
  checkRemote(label: string): string
  checked(label: string, r: RpcResult<'apps.check'>): string
  versions(label: string, v: RpcResult<'apps.versions'>): string
  noSnapshots(label: string): string
  noVersion(label: string, id: string): string
  alreadyVersion(label: string): string
  restored(label: string, target: Snapshot): string
  runs(label: string, runs: RpcResult<'apps.runs'>, all: Projects): string
  errors(label: string, e: RpcResult<'apps.errors'>): string
  usage(label: string, u: RpcResult<'apps.usage'>): string
}

export type AppUpkeepMethod =
  | 'projects.list'
  | 'machines.list'
  | 'apps.list'
  | 'apps.versions'
  | 'apps.restoreVersion'
  | 'apps.restart'
  | 'apps.check'
  | 'apps.runs'
  | 'apps.errors'
  | 'apps.usage'
type Calls = WindowCalls<AppUpkeepMethod>

export type AppsProjects = Pick<SessionProjects, 'readProjects' | 'findProject' | 'files'>

export type AppUpkeepFlowHost = { readonly window: WindowPort<AppUpkeepMethod>; readonly askChange: AskChange; readonly appUpkeepTexts: AppUpkeepTexts }

type Ref = { appId: string; projectId: string | null; machine?: string }

type Found = { app: ExternalAppInfo; all: Projects; label: string; ref: Ref }

export class AppUpkeepFlow {
  constructor(
    private readonly host: AppUpkeepFlowHost,
    private readonly projects: AppsProjects,
    private readonly findApp: FindApp,
  ) {}

  private get texts(): AppUpkeepTexts {
    return this.host.appUpkeepTexts
  }

  private onApp(named: string, project: string | undefined, run: (call: Calls, f: Found) => Promise<FlowAnswer>): Promise<FlowAnswer> {
    return withWindow(this.host.window(), this.texts.noWindow, async (call) => {
      const [apps, all] = await Promise.all([call('apps.list', {}), this.projects.readProjects(call)])
      const found = this.findApp(apps, all, named, project, this.texts, this.texts.findHint)
      if ('error' in found) return { ok: false, error: found.error }
      const app = found.app
      return run(call, { app, all, label: appPlaceLabel(app, all), ref: { appId: app.appId, projectId: app.projectId, ...onMachine(app) } })
    })
  }

  private async callsInProgress(call: Calls, caller: string, label: string, ref: Ref): Promise<string | null> {
    const runs = await call('apps.runs', { ...ref, limit: 50 })
    const open = runs.filter((r) => r.status === 'running' && r.kind === 'tool' && r.callerSessionId !== caller)
    if (!open.length) return null
    return this.texts.busy(label, open.length, [...new Set(open.map((r) => r.tool))].slice(0, 5))
  }

  versions(named: string, project?: string): Promise<FlowAnswer> {
    return this.onApp(named, project, async (call, { label, ref }) => ({ ok: true, text: this.texts.versions(label, await call('apps.versions', ref)) }))
  }

  restoreVersion(named: string, project: string | undefined, id: string): Promise<FlowAnswer> {
    return this.onApp(named, project, async (call, { label, ref }) => {
      const v = await call('apps.versions', ref)
      if (v.kind !== 'snapshots') return { ok: false, error: this.texts.noSnapshots(label) }
      const target = v.snapshots.find((s) => s.id === id.trim())
      if (!target) return { ok: false, error: this.texts.noVersion(label, id.trim()) }
      if (target.current) return { ok: true, text: this.texts.alreadyVersion(label) }
      await call('apps.restoreVersion', { ...ref, id: target.id })
      return { ok: true, text: this.texts.restored(label, target) }
    })
  }

  restart(caller: string, named: string, project?: string): Promise<FlowAnswer> {
    return this.onApp(named, project, async (call, { label, ref }) => {
      const busy = await this.callsInProgress(call, caller, label, ref)
      if (busy) return { ok: false, error: busy }
      await call('apps.restart', ref)
      return { ok: true, text: this.texts.restarted(label) }
    })
  }

  check(caller: string, named: string, project?: string): Promise<FlowAnswer> {
    return this.onApp(named, project, async (call, { app, label, ref }) => {
      if (app.machine) return { ok: false, error: this.texts.checkRemote(label) }
      const busy = await this.callsInProgress(call, caller, label, ref)
      if (busy) return { ok: false, error: busy }
      return { ok: true, text: this.texts.checked(label, await call('apps.check', { appId: app.appId, projectId: app.projectId })) }
    })
  }

  runs(named: string, project?: string, limit?: number): Promise<FlowAnswer> {
    return this.onApp(named, project, async (call, { all, label, ref }) => {
      const n = Math.min(Math.max(Math.trunc(limit ?? 20), 1), 100)
      return { ok: true, text: this.texts.runs(label, await call('apps.runs', { ...ref, limit: n }), all) }
    })
  }

  errors(named: string, project?: string): Promise<FlowAnswer> {
    return this.onApp(named, project, async (call, { label, ref }) => ({ ok: true, text: this.texts.errors(label, await call('apps.errors', ref)) }))
  }

  usage(named: string, project?: string): Promise<FlowAnswer> {
    return this.onApp(named, project, async (call, { label, ref }) => ({ ok: true, text: this.texts.usage(label, await call('apps.usage', ref)) }))
  }
}
